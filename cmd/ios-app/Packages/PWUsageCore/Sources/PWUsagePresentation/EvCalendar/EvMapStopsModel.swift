import Foundation
import Observation
import PWUsageCore

/// Owns the session's in-memory pins and shared fetch. Rebuilding a view or switching cars
/// must not cancel a request that other screens are waiting for.
@MainActor
@Observable
final class EvMapStopsModel {
    private(set) var stops: EvMapStops?
    private let now: () -> Date
    @ObservationIgnored private var task: Task<Void, Never>?
    @ObservationIgnored private var token = 0
    @ObservationIgnored private var lastFailureAt: Date?

    init(now: @escaping () -> Date) {
        self.now = now
    }

    func cancelRequest() {
        token += 1
        task?.cancel()
        task = nil
    }

    func reset() {
        cancelRequest()
        lastFailureAt = nil
        stops = nil
    }

    /// Read the plan again after suspension. A new trip needs another fetch, but removing
    /// a trip can reuse the current pins. A nil plan means trips aren't verified yet.
    func refresh(
        force: Bool,
        siteID: String,
        api: any EvMapStopReading,
        isCurrent: @escaping @MainActor () -> Bool,
        plannedKeys: @escaping @MainActor () -> Set<String>?
    ) async {
        guard isCurrent(), let keys = plannedKeys() else { return }
        if let running = task {
            let joined = token
            await running.value
            guard force, isCurrent() else { return }
            // Forced callers share the first fetch started after the one they joined.
            if token != joined {
                await task?.value
                return
            }
            return await refresh(force: true, siteID: siteID, api: api, isCurrent: isCurrent, plannedKeys: plannedKeys)
        }
        if !force {
            let started = now()
            if stops?.isCurrent(for: keys, now: started) == true { return }
            if let lastFailureAt, started.timeIntervalSince(lastFailureAt) < EvMapStops.retryInterval { return }
        }
        token += 1
        let request = token
        let running = Task {
            await fetch(api: api, siteID: siteID, keys: keys, request: request, isCurrent: isCurrent)
            guard token == request else { return }
            task = nil
            // Re-enter through the ordinary retry window even when the plan changed during a failure.
            if isCurrent(), let latest = plannedKeys(), !latest.isSubset(of: keys) {
                await refresh(force: false, siteID: siteID, api: api, isCurrent: isCurrent, plannedKeys: plannedKeys)
            }
        }
        task = running
        await running.value
    }

    private func fetch(
        api: any EvMapStopReading, siteID: String, keys: Set<String>, request: Int,
        isCurrent: @MainActor () -> Bool
    ) async {
        do {
            let response = try await api.fetchEvTransientMapStops(siteID: siteID, date: nil)
            guard token == request else { return }
            if isCurrent() {
                stops = EvMapStops(home: response.home, stops: response.stops, fetchedAt: now(), plannedKeys: keys)
                lastFailureAt = nil
            }
        } catch {
            guard token == request else { return }
            if isCurrent(), !(error is CancellationError) { lastFailureAt = now() }
        }
    }
}
