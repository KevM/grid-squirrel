import Foundation
import Observation
import PWUsageCore

/// What the full-screen trips map is looking at.
enum EvTripFocus: Equatable {
    case all
    /// An ISO day, `2026-12-11`.
    case day(String)
    /// A trip's stable key.
    case trip(String)
}

/// One day's trips, in order, with combined trips grouped.
struct EvTripDay: Identifiable {
    let date: String
    let groups: [EvTripGroup]
    var id: String { date }

    static func group(_ trips: [EvTripForecast], dates: [String]? = nil) -> [EvTripDay] {
        var order: [String] = []
        var byDay: [String: [EvTripForecast]] = [:]
        for trip in trips {
            if byDay[trip.date] == nil { order.append(trip.date) }
            byDay[trip.date, default: []].append(trip)
        }
        return (dates ?? order).compactMap { date in
            guard let stops = byDay[date] else { return nil }
            return EvTripDay(date: date, groups: EvTripGroup.group(stops))
        }
    }
}

/// One car’s editor queue, shared by the timeline and All Trips. Map stops stay on the page.
@MainActor @Observable
class EvTripEditor: Identifiable {
    enum Phase: Equatable {
        case loading
        case ready
        case failed(String)
    }

    private(set) var phase: Phase = .loading
    /// This car's trips, in order of start, including excluded and skipped ones.
    private(set) var trips: [EvTripForecast] = []
    /// Home as the trips answer knows it, for when the page holds no stops.
    private(set) var home: EvLatLng?
    /// Why the last change failed, until the next one.
    private(set) var mutationError: String?
    private(set) var undo: TripUndo?
    private var undoing = false
    private(set) var isWriting = false
    private(set) var editedForecast: String?

    @ObservationIgnored let undoNow: () -> ContinuousClock.Instant
    var undoDeadline: ContinuousClock.Instant? { undo?.deadline }

    func expireUndo(at now: ContinuousClock.Instant) {
        if let undo, now >= undo.deadline { self.undo = nil }
    }

    func updateUndoImpact(_ impact: (String) -> TripCombinationImpact?) {
        guard let change = undo, change.deadline > undoNow(), case .setCombined(false) = change.action,
              change.impact == nil, !isWriting else { return }
        undo?.impact = impact(change.key)
    }

    func undoChange() {
        guard let undo, undoMessage != nil, let trip = trips.first(where: { $0.stableKey == undo.key }) else { return }
        undoing = true
        enqueue(trip, undo.action)
    }

    private(set) var focus: EvTripFocus = .all
    @ObservationIgnored private let api: (any EvTripEditing)?
    @ObservationIgnored private let siteID: String
    @ObservationIgnored let jobID: String?
    /// False once the sign-in or home this screen opened for has changed: nothing is then written or reported.
    @ObservationIgnored private let sessionIsCurrent: @MainActor () -> Bool
    @ObservationIgnored private let locationChanged: @MainActor () -> Bool
    private var receivedStaleEstimates = false
    var distancesInvalidated: Bool { receivedStaleEstimates || locationChanged() }

    func isCurrent() -> Bool { sessionIsCurrent() && !distancesInvalidated }

    /// Told, after a batch of changes was sent, so the page behind can fetch its forecast, trips and stops.
    @ObservationIgnored private let onChanged: @MainActor (EvTripMutationResponse) -> Void
    /// What the server last answered with, before this screen's waiting changes were laid over it, so a change it
    /// rejected can be taken back even when the reload that follows fails too.
    @ObservationIgnored private var serverTrips: [EvTripForecast] = []
    @ObservationIgnored private var pendingMutations: [String: PendingTripMutation] = [:]
    @ObservationIgnored private var mutationQueueOrder: [String] = []
    @ObservationIgnored private var mutationTask: Task<Void, Never>?

    init(
        api: (any EvTripEditing)?, siteID: String, jobID: String?,
        initialTrips: [EvTripForecast] = [], isCurrent: @escaping @MainActor () -> Bool,
        locationChanged: @escaping @MainActor () -> Bool = { false },
        undoNow: @escaping () -> ContinuousClock.Instant = { .now },
        onChanged: @escaping @MainActor (EvTripMutationResponse) -> Void
    ) {
        self.undoNow = undoNow
        self.api = api
        self.siteID = siteID
        self.jobID = jobID
        // Restoring access need not advance the generation. A model opened offline
        // must stay inactive so the cover starts a fresh load on verification.
        let verifiedAtOpen = isCurrent()
        sessionIsCurrent = { verifiedAtOpen && isCurrent() }
        self.locationChanged = locationChanged
        self.onChanged = onChanged
        if verifiedAtOpen, !initialTrips.isEmpty { setTripsKeepingPending(initialTrips) }
        if !verifiedAtOpen { phase = .failed("Check your connection and try again.") }
    }

    var days: [EvTripDay] { EvTripDay.group(trips) }

    func isPlanned(_ trip: EvTripForecast) -> Bool { !trip.excluded && trip.skipReason == nil }

    var plannedCount: Int { trips.count { isPlanned($0) } }

    /// The keys of the trips the map shows as pins: every planned trip.
    var plannedKeys: [String] { trips.filter(isPlanned).map(\.stableKey) }

    /// Whether the trip belongs to the previous one on its day, for "Combine with ...".
    func previousActiveTrip(before trip: EvTripForecast) -> EvTripForecast? {
        guard isPlanned(trip) else { return nil }
        return trips.last { other in
            other.stableKey != trip.stableKey && other.date == trip.date && isPlanned(other)
                && other.startAt < trip.startAt
        }
    }

    // MARK: - Focus

    func tapTrip(_ key: String) { focus = focus == .trip(key) ? .all : .trip(key) }

    func tapDay(_ date: String) { focus = focus == .day(date) ? .all : .day(date) }

    func showAll() { focus = .all }

    /// The row to keep in sight for the focus: the picked trip, or the first one of the picked day.
    var focusedRowKey: String? {
        switch focus {
        case .all: nil
        case .day(let date): days.first { $0.date == date }?.groups.first?.trips.first?.stableKey
        case .trip(let key): key
        }
    }

    /// The trips the focus holds.
    private var focusedKeys: [String] {
        switch focus {
        case .all: plannedKeys
        case .day(let date): trips.filter { $0.date == date && isPlanned($0) }.map(\.stableKey)
        case .trip(let key): [key]
        }
    }

    /// The stops to frame: the focus's, from those the page holds, and never a trip that is out of the plan (it has
    /// no pin to frame, though the page may still hold its stop).
    func framedStops(in stops: [EvTransientMapStop]) -> [EvTransientMapStop] {
        let planned = Set(plannedKeys)
        return SmartShiftTripFraming.stops(for: focusedKeys.filter(planned.contains), in: stops)
    }

    /// The drives to draw a route for: the picked day's, or the way to the picked trip. None when all are shown,
    /// where the lines would only tangle.
    func routeLegs(stops: [EvTransientMapStop], home: EvLatLng?) -> [EvRouteLeg] {
        let framed = framedStops(in: stops)
        let groups: [EvTripGroup]
        switch focus {
        case .all: return []
        case .day(let date):
            groups = EvTripGroup.group(trips.filter { $0.date == date && isPlanned($0) })
        case .trip(let key):
            groups = [EvTripGroup(trips: trips.filter { $0.stableKey == key })]
        }
        return EvRouteLeg.legs(
            groups: groups.map { group in
                group.trips.compactMap { trip in framed.first { $0.id == trip.stableKey } }
            },
            home: home ?? self.home)
    }

    /// Whether the screen should stay open with these jobs: its car is among them, or it shows every car.
    func isOpen(forJobs jobIDs: [String]) -> Bool {
        jobID.map(jobIDs.contains) ?? true
    }

    /// The pins on the map: every planned trip's stop.
    func pinnedStops(in stops: [EvTransientMapStop]) -> [EvTransientMapStop] {
        SmartShiftTripFraming.stops(for: plannedKeys, in: stops)
    }

    /// Home and the focus's stops, or nil to leave the map where it is: nothing in focus has a stop.
    func region(stops: [EvTransientMapStop], home: EvLatLng?) -> EvMapRegion? {
        let points = framedStops(in: stops).map { EvLatLng(latitude: $0.latitude, longitude: $0.longitude) }
        guard !points.isEmpty else { return nil }
        return EvMapFit.region(home: home ?? self.home, stops: points)
    }

    /// A focus on something that is gone, or on a day with nothing planned left, goes back to all.
    private func reconcileFocus() {
        switch focus {
        case .all: break
        case .day(let date):
            if !trips.contains(where: { $0.date == date && isPlanned($0) }) { focus = .all }
        case .trip(let key):
            if !trips.contains(where: { $0.stableKey == key }) { focus = .all }
        }
    }

    /// Loads the trips. A failure replaces a list not yet loaded with the failure, but leaves a list on screen
    /// alone and only says why. Changes still waiting stay applied over what the server answers.
    func reload() async { _ = await reloadTrips() }

    func reloadTrips() async -> Bool {
        guard isCurrent() else { return false }
        guard let api else {
            phase = .ready
            return true
        }
        do {
            let response = try await api.fetchEvCalendarTrips(siteID: siteID)
            guard isCurrent() else { return false }
            editedForecast = nil
            setTripsKeepingPending(response.trips)
            home = response.home
            phase = .ready
            return true
        } catch {
            guard isCurrent() else { return false }
            let message = (error as? PWUsageAPIError)?.errorDescription ?? "Could not load upcoming trips."
            if phase == .ready {
                mutationError = message
            } else {
                phase = .failed(message)
            }
            return false
        }
    }

    private func setTrips(_ all: [EvTripForecast]) {
        trips = all.filter { trip in jobID.map { trip.vehicleJobId == $0 } ?? true }
            .sorted { ($0.date, $0.startAt) < ($1.date, $1.startAt) }
        reconcileFocus()
    }

    func toggleExcluded(_ trip: EvTripForecast) { enqueue(trip, .setExcluded(!trip.excluded)) }

    func toggleCombined(_ trip: EvTripForecast) { enqueue(trip, .setCombined(!trip.chainedFromPrevious)) }

    func ignorePlace(_ trip: EvTripForecast) { enqueue(trip, .ignorePlace(label: trip.displayTitle)) }

    /// Returns once every change made so far has been answered.
    func waitUntilIdle() async { await mutationTask?.value }

    // A move invalidates both the displayed list and any answers still in flight.
    // Report the completed write so the dashboard can reconcile the new location.
    private func retireEditor(after result: EvTripMutationResponse) {
        receivedStaleEstimates = true
        dropQueue()
        setTripsKeepingPending([])
        home = nil
        onChanged(result)
    }

    private func recoverEditor(from error: any Error) async -> Bool {
        dropQueue()
        guard sessionIsCurrent() else { return false }
        if !distancesInvalidated {
            mutationError = (error as? PWUsageAPIError)?.errorDescription ?? "Could not update trip."
            // Roll back first in case the reload fails. Keep edits queued during the read.
            setTripsKeepingPending(serverTrips)
            await reload()
        }
        guard sessionIsCurrent() else {
            dropQueue()
            return false
        }
        // A move may race either the write or the recovery read. Retire the
        // editor but still ask the current home to verify the write.
        if distancesInvalidated {
            retireEditor(after: EvTripMutationResponse(trips: []))
            return false
        }
        return true
    }

    private func enqueue(_ trip: EvTripForecast, _ mutation: PendingTripMutation) {
        guard isCurrent() else { return }
        let key = trip.stableKey
        mutationError = nil
        undo = nil
        editedForecast = nil
        isWriting = true
        applyLocally(key: key, mutation)
        pendingMutations[key] = mutation
        if !mutationQueueOrder.contains(key) { mutationQueueOrder.append(key) }
        guard mutationTask == nil else { return }
        mutationTask = Task { await drainQueue() }
    }

    private func drainQueue() async {
        defer {
            mutationTask = nil
            isWriting = false
            undoing = false
        }
        guard let api else { return }
        var latestResult: EvTripMutationResponse?
        while !mutationQueueOrder.isEmpty {
            guard isCurrent() else { return dropQueue() }
            let key = mutationQueueOrder.removeFirst()
            guard let mutation = pendingMutations.removeValue(forKey: key),
                  let current = trips.first(where: { $0.stableKey == key }) else { continue }
            do {
                let result = try await send(api: api, tripID: current.id, mutation)
                guard sessionIsCurrent() else { return dropQueue() }
                if distancesInvalidated || result.forecast?.hasStaleTripEstimates == true {
                    retireEditor(after: result)
                    return
                }
                setTripsKeepingPending(result.trips)
                latestResult = result
                undo = undoing ? nil : TripUndo(key: key, reversing: mutation, at: undoNow())
            } catch {
                undo = nil
                guard await recoverEditor(from: error) else { return }
                // The failed write may have committed. Never publish an earlier
                // forecast alongside the recovered list. Ask for a fresh pair.
                if latestResult != nil || Self.mayHaveCommitted(error) {
                    latestResult = EvTripMutationResponse(trips: serverTrips, forecast: nil)
                }
            }
        }
        if let latestResult, isCurrent() {
            editedForecast = latestResult.forecast?.generatedAt
            onChanged(latestResult)
        }
    }

    private static func mayHaveCommitted(_ error: any Error) -> Bool {
        switch error {
        case PWUsageAPIError.requestRejected, PWUsageAPIError.signInRequired, PWUsageAPIError.updateRequired:
            false
        default:
            true
        }
    }

    private func dropQueue() {
        pendingMutations = [:]
        mutationQueueOrder = []
    }

    private func send(
        api: any EvTripEditing, tripID: Int, _ mutation: PendingTripMutation
    ) async throws -> EvTripMutationResponse {
        switch mutation {
        case .setExcluded(let excluded):
            try await api.setEvTripExcluded(siteID: siteID, tripID: tripID, excluded: excluded)
        case .setCombined(let combined):
            try await api.setEvTripChained(siteID: siteID, tripID: tripID, chained: combined)
        case .ignorePlace(let label):
            try await api.ignoreEvTripLocation(siteID: siteID, tripID: tripID, label: label)
        }
    }

    private func applyLocally(key: String, _ mutation: PendingTripMutation) {
        guard let index = trips.firstIndex(where: { $0.stableKey == key }) else { return }
        trips[index] = Self.applied(mutation, to: trips[index])
        // A trip taken out of the plan can't stay what the map is looking at.
        switch mutation {
        case .setCombined: return
        case .setExcluded(let excluded): if !excluded { return }
        case .ignorePlace: break
        }
        if focus == .trip(key) { focus = .all }
        reconcileFocus()
    }

    private func setTripsKeepingPending(_ answer: [EvTripForecast]) {
        serverTrips = answer
        setTrips(answer.map { trip in
            pendingMutations[trip.stableKey].map { Self.applied($0, to: trip) } ?? trip
        })
    }

    private static func applied(_ mutation: PendingTripMutation, to trip: EvTripForecast) -> EvTripForecast {
        switch mutation {
        case .setExcluded(let excluded): trip.with(excluded: excluded)
        case .setCombined(let combined): trip.with(chainedFromPrevious: combined)
        case .ignorePlace: trip.with(excluded: true, skipReason: "ignored_location")
        }
    }
}
