import Foundation
import PWUsageCore

/// The app validates the session and home membership before starting this load.
/// Recheck that selection after each suspension before doing more work.
@MainActor
struct BackgroundForecastLoader {
    let api: any PWUsageApplicationAPI
    let history: SolarHistoryStore
    let records: any SolarLayoutRecordSource

    func load(
        scope: SolarForecastSiteScope, service: any SolarForecastServing, now: Date,
        isCurrent: () -> Bool
    ) async throws -> Bool {
        let siteID = scope.siteID
        let isEnabled = try? await history.isEnabled(scope: scope)
        guard isCurrent() else { return false }
        let isSynced = (try? await history.isSynced(scope: scope, within: 86_400, now: now)) == true
        guard isCurrent(), let record = try await records.record(scope: scope), isCurrent(),
              let site = AutomaticSolarSite(scope: scope, status: record.response(historyEnabled: true)) else {
            return false
        }
        // Recheck a saved denial because it may predate removal of the beta gate.
        if !isSynced || isEnabled == false {
            let syncResult = try? await history.sync(scope: scope, api: api, now: now)
            guard isCurrent(), case .synced = syncResult else { return false }
        }
        let context = try await api.fetchLoadPlanningContext(siteID: siteID)
            .validating(siteID: siteID, now: now)
        guard isCurrent() else { return false }
        let hours = (try? await history.hourlyActuals(scope: scope, now: now)) ?? []
        guard isCurrent(), let zone = TimeZone(identifier: context.site.timezone) else { return false }
        guard let request = site.request(at: now, timeZone: zone, manual: false) else { return false }
        let publication = await service.publication(for: request, actuals: hours)
        return isCurrent() && publication != nil
    }
}
