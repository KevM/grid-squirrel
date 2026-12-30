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
        // A request already running, such as a manual sync, may find the calendar. Asking now would cancel it.
        while let running = evCalendarTask {
            _ = await running.value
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
