import Foundation

extension DashboardCoordinator {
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
}
