import Foundation
import PWUsageCore

extension DashboardCoordinator {
    /// Whether the loaded forecast has seen this calendar. One added on another device isn't in it yet.
    func evForecastCovers(subscriptionID: String) -> Bool {
        loadedEvForecast?.subscriptions.contains { $0.id == subscriptionID } ?? false
    }

    /// Trip counts need a forecast that has seen every calendar. Smart Shift may not have asked for one yet, or a
    /// calendar may have been added on another device since.
    func loadEvForecast(covering subscriptions: [EvCalendarSubscription]) async {
        let generation = siteGeneration
        guard await waitForLocationSync() else { return }
        // A sync or request already running may find the calendar. Asking before it has its trips would fail it.
        while evCalendarReloads.isRunning || evForecast.task != nil {
            await evCalendarReloads.wait()
            _ = await evForecast.task?.value
            guard generation == siteGeneration, !Task.isCancelled else { return }
        }
        guard !subscriptions.allSatisfy({ evForecastCovers(subscriptionID: $0.id) }) else { return }
        await refreshEvCalendarForecast(bypassCooldown: loadedEvForecast != nil)
    }

    /// One calendar's planned trips, or nil until a forecast that covers it has its trips.
    func plannedEvTripCount(subscriptionID: String) -> Int? {
        guard evTripsAreKnown, evForecastCovers(subscriptionID: subscriptionID) else { return nil }
        return EvTripSummary.plannedCount(in: evTrips, subscriptionID: subscriptionID, now: now())
    }
}

/// The calendar syncs and reloads under way. Each spans a forecast and then its trips, so `evForecast.task` alone
/// can't say when one has finished.
@MainActor
final class EvCalendarReloads {
    private var running = 0
    private var waiters: [CheckedContinuation<Void, Never>] = []

    var isRunning: Bool { running > 0 }

    func begin() {
        running += 1
    }

    func end() {
        running -= 1
        guard running == 0 else { return }
        let ready = waiters
        waiters = []
        ready.forEach { $0.resume() }
    }

    /// Returns once nothing is running. A reload always ends, so this does too.
    func wait() async {
        guard isRunning else { return }
        await withCheckedContinuation { waiters.append($0) }
    }
}
