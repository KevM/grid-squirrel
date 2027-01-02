import Foundation
import Observation
import PWUsageCore

/// Settings › EV Calendars: the home's linked calendars and ignored places, and the calls that change
/// them. Edits save as they happen; distance edits refresh after a pause or on leaving.
@MainActor
@Observable
final class EvCalendarSettingsModel {
    enum Phase: Equatable {
        case loading
        case loaded
        case failed(String)
    }

    enum AddProgress {
        case syncing
        case refreshingTrips
    }

    private(set) var addProgress: AddProgress?
    private(set) var phase = Phase.loading
    private(set) var subscriptions: [EvCalendarSubscription] = []
    private(set) var ignoredLocations: [EvIgnoredLocation] = []
    private(set) var errorMessage: String?
    private(set) var isSyncing = false

    var showsEmptyState: Bool { phase == .loaded && subscriptions.isEmpty }

    func needsHomeLocation(for subscriptionID: String? = nil) -> Bool {
        subscriptions.contains {
            (subscriptionID == nil || $0.id == subscriptionID) && $0.lastStatus == "no_home_location"
        }
    }

    enum Footer: Equatable {
        case updating
        case message(String)
        case none
    }

    static let refreshFailure = "Could not refresh calendar trips. Try syncing again."

    func footer(updatingTrips: Bool, refreshFailed: Bool, forecast: EvCalendarForecast?) -> Footer {
        if isSyncing || updatingTrips { return .updating }
        guard errorMessage == nil else { return .none }
        if refreshFailed { return .message(Self.refreshFailure) }
        guard let forecast, forecast.siteId == siteID, let advice = forecast.calendarAdvice else { return .none }
        return .message(advice)
    }

    private let siteID: String
    private let isCurrent: @MainActor () -> Bool
    private var loadRevision = 0
    // A mutation returns only its own list. A pending load can still supply the other fields.
    private var subscriptionRevision = 0
    private var placeRevision = 0
    var canSync: Bool { api != nil && isCurrent() }
    private let api: (any EvCalendarSettingsAPI)?
    private let refreshForecast: @MainActor () async -> Void
    private let syncForecast: @MainActor (Bool) async -> Bool
    private let applyPlaceResult: @MainActor (EvTripMutationResponse) async -> Void
    private let tripProgress: @MainActor (Bool) -> Void
    private var pendingSaves = 0
    private var savedSinceLastRefresh = false
    /// The last save in line. Saves run one at a time, so each compares against the answer to the
    /// one before it and a quick change back is never skipped.
    private var lastSave: Task<Void, Never>?

    init(
        siteID: String,
        api: (any EvCalendarSettingsAPI)?,
        refreshForecast: @escaping @MainActor () async -> Void,
        syncForecast: @escaping @MainActor (Bool) async -> Bool,
        isCurrent: @escaping @MainActor () -> Bool = { true },
        tripProgress: @escaping @MainActor (Bool) -> Void = { _ in },
        applyPlaceResult: @escaping @MainActor (EvTripMutationResponse) async -> Void
    ) {
        self.siteID = siteID
        self.isCurrent = isCurrent
        self.api = api
        self.refreshForecast = refreshForecast
        self.syncForecast = syncForecast
        self.tripProgress = tripProgress
        self.applyPlaceResult = applyPlaceResult
    }

    /// Load the list before consulting the forecast. A sync can finish during the fetch.
    func loadList(using forecast: any EvCalendarListForecast) async {
        await load()
        guard isCurrent(), !Task.isCancelled else { return }
        adoptSyncStatus(from: forecast.syncedSubscriptions)
        await forecast.loadForecast(covering: subscriptions)
    }

    /// Keep the refresh alive if replacing the list cancels SwiftUI's refresh task.
    func refreshList(using forecast: any EvCalendarListForecast) async {
        await Task {
            if subscriptions.isEmpty {
                await loadList(using: forecast)
            } else {
                await syncNow()
            }
        }.value
    }

    func load() async {
        guard let api, isCurrent(), !Task.isCancelled else { return }
        loadRevision += 1
        let revision = loadRevision
        let subscriptionsAtStart = subscriptionRevision
        let placesAtStart = placeRevision
        do {
            let response = try await api.fetchEvCalendarSubscriptions(siteID: siteID)
            guard revision == loadRevision, isCurrent(), !Task.isCancelled else { return }
            if subscriptionsAtStart == subscriptionRevision { subscriptions = response.subscriptions }
            if placesAtStart == placeRevision { ignoredLocations = response.ignoredLocations }
            phase = .loaded
            errorMessage = nil
        } catch {
            guard revision == loadRevision, isCurrent(), !Task.isCancelled else { return }
            guard subscriptionsAtStart == subscriptionRevision else { return }
            let message = Self.message(error, fallback: "Could not load calendars.")
            if phase == .loaded { errorMessage = message } else { phase = .failed(message) }
        }
    }

    /// A forecast can sync the calendars after `load()` read them, so the rows take its newer results.
    func adoptSyncStatus(from synced: [EvCalendarSubscription]) {
        let updated = subscriptions.map { current in
            synced.first { $0.id == current.id }.map(current.withSyncResult(ifNewerIn:)) ?? current
        }
        if updated != subscriptions { subscriptions = updated }
    }

    func syncNow(saving edit: (id: String, fields: EvCalendarFields)? = nil) async {
        guard canSync, !isSyncing, !Task.isCancelled else { return }
        isSyncing = true
        defer { isSyncing = false }
        let sync = enqueue {
            await self.performSync(saving: edit)
        }
        await withTaskCancellationHandler {
            await sync.value
        } onCancel: {
            sync.cancel()
        }
    }

    private func performSync(saving edit: (id: String, fields: EvCalendarFields)?) async {
        errorMessage = nil
        if let edit, await save(edit.id, edit.fields) != nil { return }
        guard isCurrent(), !Task.isCancelled else { return }
        let hadEdits = savedSinceLastRefresh
        savedSinceLastRefresh = false
        let succeeded = await syncForecast(hadEdits)
        guard isCurrent(), !Task.isCancelled else { return }
        if !succeeded, hadEdits { savedSinceLastRefresh = true }
        await load()
        if !succeeded, isCurrent(), !Task.isCancelled {
            errorMessage = "Could not sync calendar trips. Try again."
        }
    }

    /// Adds a calendar. Returns nil on success, or the message to show in the Add sheet.
    func add(url: String, fields: EvCalendarFields) async -> String? {
        guard addProgress == nil else { return "A calendar is already syncing." }
        addProgress = .syncing
        defer { addProgress = nil }
        return await enqueue { await self.createSubscription(url: url, fields: fields) }.value
    }

    private func createSubscription(url: String, fields: EvCalendarFields) async -> String? {
        guard isCurrent(), let api else { return nil }
        let fields = fields.normalized
        do {
            let result = try await api.createEvCalendarSubscription(
                siteID: siteID, url: url.trimmingCharacters(in: .whitespacesAndNewlines),
                label: fields.label, taggedOnly: fields.taggedOnly, maxRoundTripMiles: fields.maxRoundTripMiles
            )
            guard isCurrent() else { return nil }
            subscriptionRevision += 1
            subscriptions = result.subscriptions
            phase = .loaded
            errorMessage = nil
            addProgress = .refreshingTrips
            await refreshForecast()
            return nil
        } catch {
            guard isCurrent() else { return nil }
            return Self.message(error, fallback: "Could not add calendar.")
        }
    }

    /// Saves one calendar's settings when they differ from the server's, after any save already
    /// running. The forecast waits for `endEditing()`. Returns the failure message, if any, for the
    /// edit screen.
    @discardableResult
    func update(_ id: String, to fields: EvCalendarFields) async -> String? {
        await enqueueSave(id, fields).value
    }

    private func enqueueSave(_ id: String, _ fields: EvCalendarFields) -> Task<String?, Never> {
        pendingSaves += 1
        return enqueue {
            defer { self.pendingSaves -= 1 }
            return await self.save(id, fields)
        }
    }

    /// Reserve the queue position before suspending. Sync Now includes its subscription reload
    /// so a later draft always compares against the result of the preceding operation.
    private func enqueue<Result: Sendable>(
        _ operation: @escaping @MainActor () async -> Result
    ) -> Task<Result, Never> {
        let previous = lastSave
        let task = Task { @MainActor in
            await previous?.value
            return await operation()
        }
        lastSave = Task { _ = await task.value }
        return task
    }

    private func save(_ id: String, _ fields: EvCalendarFields) async -> String? {
        guard isCurrent(), let api, let current = subscriptions.first(where: { $0.id == id }) else { return nil }
        let fields = fields.normalized
        guard fields != EvCalendarFields(current) else { return nil }
        do {
            let result = try await api.updateEvCalendarSubscription(
                siteID: siteID, subscriptionID: id, fields: fields
            )
            guard isCurrent() else { return nil }
            subscriptionRevision += 1
            subscriptions = result.subscriptions
            savedSinceLastRefresh = true
            errorMessage = nil
            return nil
        } catch {
            guard isCurrent() else { return nil }
            let message = Self.message(error, fallback: "Could not update calendar.")
            errorMessage = message
            return message
        }
    }

    /// Read the latest draft after the pause. Only the serialized save can compare it with
    /// the server value after earlier writes finish, including a quick change back.
    func saveDistanceAfterPause(_ id: String, miles: Double, draft: () -> EvCalendarFields?) async -> String? {
        do { try await Task.sleep(for: .milliseconds(600)) } catch { return nil }
        guard !Task.isCancelled, let fields = draft(), fields.maxRoundTripMiles == miles else { return nil }
        return await finishEditing(id, fields: fields)
    }

    /// Both the stepper and a quick tab switch flush the latest draft. Once queued, the refresh
    /// must survive the editor disappearing or another tap cancelling the debounce task.
    @discardableResult
    func finishEditing(_ id: String, fields: EvCalendarFields?) async -> String? {
        let changed = fields.map { draft in
            subscriptions.contains { $0.id == id && EvCalendarFields($0) != draft.normalized }
        } ?? false
        let showProgress = isCurrent() && (changed || pendingSaves > 0 || savedSinceLastRefresh || isSyncing)
        if showProgress { tripProgress(true) }
        defer { if showProgress { tripProgress(false) } }
        let save = fields.map { enqueueSave(id, $0) }
        return await Task { @MainActor in
            let error = await save?.value
            await endEditing()
            return error
        }.value
    }

    /// The owner left a calendar: refresh the forecast once if anything was saved.
    func endEditing() async {
        await lastSave?.value
        guard savedSinceLastRefresh else { return }
        savedSinceLastRefresh = false
        await refreshForecast()
    }

    /// Returns whether the calendar was removed.
    @discardableResult
    func delete(_ id: String) async -> Bool {
        await enqueue { await self.removeSubscription(id) }.value
    }

    private func removeSubscription(_ id: String) async -> Bool {
        guard isCurrent(), let api else { return false }
        // A second confirmation can already be queued behind the first removal.
        guard subscriptions.contains(where: { $0.id == id }) else { return false }
        do {
            let remaining = try await api.deleteEvCalendarSubscription(siteID: siteID, subscriptionID: id)
            guard isCurrent() else { return false }
            savedSinceLastRefresh = false
            subscriptionRevision += 1
            subscriptions = remaining
            errorMessage = nil
            await refreshForecast()
            return true
        } catch {
            guard isCurrent() else { return false }
            errorMessage = Self.message(error, fallback: "Could not remove calendar.")
            return false
        }
    }

    func removeIgnoredPlace(_ id: Int) async {
        await enqueue { await self.deleteIgnoredPlace(id) }.value
    }

    private func deleteIgnoredPlace(_ id: Int) async {
        guard isCurrent(), let api, ignoredLocations.contains(where: { $0.id == id }) else { return }
        do {
            let result = try await api.removeEvIgnoredLocation(siteID: siteID, ignoredID: id)
            guard isCurrent() else { return }
            await applyPlaceChange(result)
        } catch {
            guard isCurrent() else { return }
            errorMessage = Self.message(error, fallback: "Could not remove ignored place.")
        }
    }

    private func applyPlaceChange(_ result: EvTripMutationResponse) async {
        errorMessage = nil
        if let list = result.ignoredLocations {
            placeRevision += 1
            ignoredLocations = list
        }
        await applyPlaceResult(result)
    }

    private static func message(_ error: Error, fallback: String) -> String {
        EvCalendarSyncStatusPresentation.formatError(error, fallback: fallback)
    }
}
