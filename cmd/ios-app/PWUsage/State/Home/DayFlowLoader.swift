import Foundation
import PWUsageCore

/// One site-local chart day. Keep the day key and disk range tied to the same
/// calendar even when the phone's time zone differs from the home's.
@MainActor
struct DayFlowLoader {
    enum Source { case todayPreview, navigation }

    let day: String
    let scope: SolarForecastSiteScope?
    private let midnight: Date
    private let siteID: String
    private let history: SolarHistoryStore
    private let api: (any SiteDaysAPI)?

    init(date: Date, timeZone: TimeZone, siteID: String, accountScopeID: String?,
         history: SolarHistoryStore, api: (any SiteDaysAPI)?) {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        midnight = calendar.startOfDay(for: date)
        day = SolarHistoryStore.dayString(date, timeZone: timeZone)
        scope = accountScopeID.map { SolarForecastSiteScope(accountScopeID: $0, siteID: siteID) }
        self.siteID = siteID
        self.history = history
        self.api = api
    }

    func matching(_ record: SiteDayRecord?) -> EnergyFlowDay? {
        guard let record, record.day == day, record.status != .missing else { return nil }
        return EnergyFlowDay(record: record)
    }

    func stored() async -> EnergyFlowDay? {
        guard let scope, !Task.isCancelled else { return nil }
        let days = try? await history.flowDays(scope: scope, from: midnight, to: midnight)
        return days?.first { $0.day == day }
    }

    /// Navigation caches the full usable page for adjacent swipes. Today's preview
    /// leaves history writes to the summary import and billing-cycle backfill.
    func fetch(for source: Source, authorized: () -> Bool) async -> EnergyFlowDay? {
        guard let api, !Task.isCancelled, authorized(),
              let page = try? await api.fetchSiteDays(siteID: siteID, from: day, changedSince: nil),
              !Task.isCancelled, authorized() else { return nil }
        let records = page.days.filter { $0.status != .missing }
        if source == .navigation, let scope {
            try? await history.merge(days: records, timeZone: page.timeZone, scope: scope)
            guard !Task.isCancelled, authorized() else { return nil }
        }
        return matching(records.first { $0.day == day })
    }
}
