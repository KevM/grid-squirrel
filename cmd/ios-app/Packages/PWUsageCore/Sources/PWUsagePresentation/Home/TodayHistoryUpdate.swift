import Foundation
import PWUsageCore

/// Resolve a conditional response once for the dashboard, disk cache and bill reconciliation.
struct TodayHistoryUpdate {
    let state: SiteTodayState
    let advancesHistory: Bool

    init(response: SiteTodayRefreshResponse, previous: SiteTodayState?, bill: MobileBillResponse?, at date: Date) {
        let localDate = SiteTimeZone(response.timeZone).localDayString(for: date)
        let sameDay = previous?.localDate == localDate
        // A request sent before midnight may return unchanged after midnight.
        // The validator belongs to the same day as the payload it represents.
        let day = response.unchanged ? (sameDay ? previous?.day : nil) : response.day
        let etag = response.unchanged ? (sameDay ? response.etag ?? previous?.etag : nil) : response.etag
        state = SiteTodayState(
            timeZone: response.timeZone, localDate: day?.day ?? localDate,
            status: response.status, day: day, etag: etag, checkedAt: date
        )
        advancesHistory = Self.advanced(state, previous: previous, unchanged: response.unchanged, bill: bill)
    }

    var snapshot: SiteStoreSnapshot.TodayRecord {
        SiteStoreSnapshot.TodayRecord(
            timeZoneIdentifier: state.timeZone.identifier, localDate: state.localDate, status: state.status,
            day: state.day, etag: state.etag, savedAt: state.checkedAt, checkedAt: state.checkedAt
        )
    }

    private static func advanced(
        _ state: SiteTodayState, previous: SiteTodayState?, unchanged: Bool, bill: MobileBillResponse?
    ) -> Bool {
        if state.status == .changed { return true }
        let through = state.day.flatMap { TodayEnergySummary(day: $0).energyDataThrough }
        if let through, let bill, through > (bill.sources.energyDataThrough ?? .distantPast) { return true }
        guard !unchanged, let previous else { return false }
        let previousThrough = previous.day.flatMap { TodayEnergySummary(day: $0).energyDataThrough }
        if previousThrough != through { return true }
        return state.etag != nil && previous.etag != nil && state.etag != previous.etag
    }
}
