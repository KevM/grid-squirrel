import Foundation
import Observation
import PWUsageCore

/// The editable settings of one linked calendar. The link itself is write-only, so it is not here.
struct EvCalendarFields: Equatable {
    var label: String
    var taggedOnly: Bool
    var maxRoundTripMiles: Double

    init(label: String = "", taggedOnly: Bool = false, maxRoundTripMiles: Double = 400) {
        self.label = label
        self.taggedOnly = taggedOnly
        self.maxRoundTripMiles = maxRoundTripMiles
    }

    init(_ subscription: EvCalendarSubscription) {
        self.init(
            label: subscription.label, taggedOnly: subscription.taggedOnly,
            maxRoundTripMiles: subscription.maxRoundTripMiles
        )
    }

    var normalized: EvCalendarFields {
        var copy = self
        copy.label = label.trimmingCharacters(in: .whitespacesAndNewlines)
        return copy
    }
}

/// Settings › EV Calendars: the home's linked calendars and ignored places, and the calls that change
/// them. Edits save as they happen; the forecast refreshes once when the owner leaves a calendar.
@MainActor
@Observable
final class EvCalendarSettingsModel {
    enum Phase: Equatable {
        case loading
        case loaded
        case failed(String)
    }

    private(set) var phase = Phase.loading
    private(set) var subscriptions: [EvCalendarSubscription] = []
    private(set) var ignoredLocations: [EvIgnoredLocation] = []
    private(set) var errorMessage: String?
    private(set) var isSyncing = false

    var showsEmptyState: Bool { phase == .loaded && subscriptions.isEmpty }

    private let siteID: String
    private let api: (any EvCalendarSettingsAPI)?
    private let refreshForecast: @MainActor () async -> Void
    private let syncForecast: @MainActor () async -> Void
    private let applyForecast: @MainActor (EvCalendarForecast) async -> Void
    private var savedSinceLastRefresh = false

    init(
        siteID: String,
        api: (any EvCalendarSettingsAPI)?,
        refreshForecast: @escaping @MainActor () async -> Void,
        syncForecast: @escaping @MainActor () async -> Void,
        applyForecast: @escaping @MainActor (EvCalendarForecast) async -> Void
    ) {
        self.siteID = siteID
        self.api = api
        self.refreshForecast = refreshForecast
        self.syncForecast = syncForecast
        self.applyForecast = applyForecast
    }

    func load() async {
        guard let api else { return }
        do {
            let response = try await api.fetchEvCalendarSubscriptions(siteID: siteID)
            subscriptions = response.subscriptions
            ignoredLocations = response.ignoredLocations
            phase = .loaded
        } catch {
            let message = Self.message(error, fallback: "Could not load calendars.")
            if phase == .loaded { errorMessage = message } else { phase = .failed(message) }
        }
    }

    func syncNow() async {
        guard api != nil else { return }
        isSyncing = true
        defer { isSyncing = false }
        errorMessage = nil
        await syncForecast()
        await load()
    }

    /// Adds a calendar. Returns nil on success, or the message to show in the Add sheet.
    func add(url: String, fields: EvCalendarFields) async -> String? {
        guard let api else { return nil }
        let fields = fields.normalized
        do {
            let result = try await api.createEvCalendarSubscription(
                siteID: siteID, url: url.trimmingCharacters(in: .whitespacesAndNewlines),
                label: fields.label, taggedOnly: fields.taggedOnly, maxRoundTripMiles: fields.maxRoundTripMiles
            )
            subscriptions = result.subscriptions
            phase = .loaded
            await refreshForecast()
            return nil
        } catch {
            return Self.message(error, fallback: "Could not add calendar.")
        }
    }

    /// Saves one calendar's settings when they differ from the server's. The forecast waits for
    /// `endEditing()`.
    func update(_ id: String, to fields: EvCalendarFields) async {
        guard let api, let current = subscriptions.first(where: { $0.id == id }) else { return }
        let fields = fields.normalized
        guard fields != EvCalendarFields(current) else { return }
        do {
            let result = try await api.updateEvCalendarSubscription(
                siteID: siteID, subscriptionID: id,
                label: fields.label, taggedOnly: fields.taggedOnly, maxRoundTripMiles: fields.maxRoundTripMiles
            )
            subscriptions = result.subscriptions
            savedSinceLastRefresh = true
        } catch {
            errorMessage = Self.message(error, fallback: "Could not update calendar.")
        }
    }

    /// The owner left a calendar: refresh the forecast once if anything was saved.
    func endEditing() async {
        guard savedSinceLastRefresh else { return }
        savedSinceLastRefresh = false
        await refreshForecast()
    }

    func delete(_ id: String) async {
        guard let api else { return }
        do {
            subscriptions = try await api.deleteEvCalendarSubscription(siteID: siteID, subscriptionID: id)
            await refreshForecast()
        } catch {
            errorMessage = Self.message(error, fallback: "Could not remove calendar.")
        }
    }

    /// Returns whether the place was added, so the field can clear.
    func addIgnoredPlace(_ text: String) async -> Bool {
        let place = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let api, !place.isEmpty else { return false }
        do {
            let result = try await api.addEvIgnoredLocation(siteID: siteID, location: place, label: place)
            await applyPlaceChange(result)
            return true
        } catch {
            errorMessage = Self.message(error, fallback: "Could not add ignored place.")
            return false
        }
    }

    func removeIgnoredPlace(_ id: Int) async {
        guard let api else { return }
        do {
            await applyPlaceChange(try await api.removeEvIgnoredLocation(siteID: siteID, ignoredID: id))
        } catch {
            errorMessage = Self.message(error, fallback: "Could not remove ignored place.")
        }
    }

    private func applyPlaceChange(_ result: EvTripMutationResponse) async {
        if let list = result.ignoredLocations { ignoredLocations = list }
        if let forecast = result.forecast { await applyForecast(forecast) }
    }

    private static func message(_ error: Error, fallback: String) -> String {
        EvCalendarSyncStatusPresentation.formatError(error, fallback: fallback)
    }
}
