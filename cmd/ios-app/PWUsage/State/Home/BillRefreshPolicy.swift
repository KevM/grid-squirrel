import Foundation

/// Decide when to price a bill independently of the transport and the dashboard's published state.
struct BillRefreshPolicy {
    typealias Trigger = DashboardCoordinator.RefreshTrigger
    static let forecastRefreshAge: TimeInterval = 20 * 60
    static let minimumInterval: TimeInterval = 5 * 60
    private static let scheduledInterval: TimeInterval = 30 * 60

    let cadence: EndpointCadence
    let awaitsFetch: Bool
    let forecastEnergyThrough: Date?

    func isDue(trigger: Trigger, at instant: ContinuousClock.Instant, requestTime: Date) -> Bool {
        if awaitsFetch || trigger.skipsCadence { return true }
        let aging = isAging(at: requestTime)
        let interval = trigger == .screenAppearance || aging ? Self.minimumInterval : Self.scheduledInterval
        return cadence.isDue(at: instant, interval: .seconds(interval))
    }

    func isAging(at requestTime: Date) -> Bool {
        forecastEnergyThrough.map {
            requestTime.timeIntervalSince($0) >= Self.forecastRefreshAge
        } ?? false
    }

    enum Action: Equatable {
        case yieldToPull
        case request(Trigger)
        case join
        case reconcile
    }

    /// A pull waiting for a scheduled import owns the subsequent bill check.
    /// An overlapping bill priced before the import must finish before we replace it.
    @MainActor
    static func afterToday(
        trigger: Trigger, scheduler: DashboardRefreshScheduler,
        since start: DashboardRefreshScheduler.Checkpoint, needsRecovery: Bool
    ) -> Action {
        if trigger == .scheduled, scheduler.manualRefreshCount > 0 { return .yieldToPull }
        if scheduler.alreadyRequestedBill(since: start) {
            return scheduler.billPredatesHistory ? .reconcile : .join
        }
        return .request(needsRecovery ? .automaticRecovery : trigger)
    }
}
