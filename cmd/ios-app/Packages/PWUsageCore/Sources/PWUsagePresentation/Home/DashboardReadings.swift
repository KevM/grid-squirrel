import Foundation
import PWUsageCore

/// Endpoint storage stays with the observable owner. Freshness transitions apply to all four
/// readings together, including the timeline whose validity depends on the site rather than age.
@MainActor
protocol DashboardReadings: AnyObject {
    var today: DashboardEndpointState<SiteTodayState> { get set }
    var bill: DashboardEndpointState<MobileBillResponse> { get set }
    var power: DashboardEndpointState<MobileLivePowerResponse> { get set }
    var tariffs: DashboardEndpointState<SiteTariffsTimelineResponse> { get set }
    var canFetchTariffs: Bool { get }
    var activeTariffTimeline: SiteTariffsTimelineResponse? { get }
    var cadenceNow: () -> ContinuousClock.Instant { get }
}

extension DashboardReadings {
    typealias Endpoint = DashboardRefreshScheduler.Endpoint

    func holdStaleReadings(at date: Date, seenUntil: Date? = nil) {
        today.assessFreshness(at: date, seenUntil: seenUntil)
        bill.assessFreshness(at: date, seenUntil: seenUntil)
        power.assessFreshness(at: date, seenUntil: seenUntil)
        // Tariffs depend on an applicable timeline, not the age of the last fetch.
        if canFetchTariffs, activeTariffTimeline == nil {
            tariffs.beginWaiting(at: date)
        } else {
            tariffs.freshReadingWait = nil
        }
    }

    func settleOfflineReadings(at date: Date) {
        today.settleOffline(at: date)
        power.settleOffline(at: date)
        bill.settleOffline(at: date)
        tariffs.freshReadingWait = canFetchTariffs && activeTariffTimeline == nil
            ? FreshReadingWait(since: date, hasFailed: true) : nil
    }

    func retryFailedWaits(at date: Date) {
        today.retryIfFailed(at: date)
        bill.retryIfFailed(at: date)
        power.retryIfFailed(at: date)
        tariffs.retryIfFailed(at: date)
    }

    func markWaitFailed(_ endpoint: Endpoint) {
        switch endpoint {
        case .today: today.freshReadingWait?.hasFailed = true
        case .bill: bill.freshReadingWait?.hasFailed = true
        case .power: power.freshReadingWait?.hasFailed = true
        case .tariffs: tariffs.freshReadingWait?.hasFailed = true
        }
    }

    var todayAwaitsFetch: Bool { today.awaitsFetch }
    var billAwaitsFetch: Bool { bill.awaitsFetch }
    var powerAwaitsFetch: Bool { power.awaitsFetch }
    var tariffsAwaitsFetch: Bool { tariffs.awaitsFetch }

    /// Records a completed attempt on the endpoint's monotonic cadence. Callers
    /// record after a request finishes and never for an abandoned one, so a
    /// cancelled request cannot consume a retry window.
    func recordAttempt(_ endpoint: Endpoint) {
        let cadence = cadenceNow()
        switch endpoint {
        case .today:
            today.cadence.recordAttempt(at: cadence)
        case .bill:
            bill.cadence.recordAttempt(at: cadence)
        case .power:
            power.cadence.recordAttempt(at: cadence)
        case .tariffs:
            tariffs.cadence.recordAttempt(at: cadence)
        }
    }

    func resetCadences() {
        today.cadence.reset()
        power.cadence.reset()
        bill.cadence.reset()
        tariffs.cadence.reset()
    }
}
