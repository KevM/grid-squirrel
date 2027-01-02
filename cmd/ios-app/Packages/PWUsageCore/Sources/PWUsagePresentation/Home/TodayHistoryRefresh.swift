import Foundation
import PWUsageCore

/// History imports and pending checks share a site-local validator. Only the initial
/// request may import data. Follow-ups must remain read-only even after a pull.
struct TodayHistoryRefresh {
    var pendingDelays: [Duration] = [.seconds(2), .seconds(3), .seconds(5)]

    func interval(status: MobileHistoryRefreshStatus?, through: Date?, revalidating: Bool, at now: Date) -> Duration {
        let stale = through.map { now.timeIntervalSince($0) > 3600 } ?? true
        return status == .pending || (revalidating && stale) ? .seconds(300) : .seconds(1800)
    }

    func request(
        mode: SiteTodayRefreshRequest.Mode, previous: SiteTodayState?, at now: Date
    ) -> SiteTodayRefreshRequest {
        guard let previous, let etag = previous.etag, !etag.isEmpty,
              previous.localDate == SiteTimeZone(previous.timeZone).localDayString(for: now)
        else { return SiteTodayRefreshRequest(mode: mode) }
        return SiteTodayRefreshRequest(mode: mode, knownEtag: etag)
    }

    @MainActor
    func checkPending(
        siteID: String, api: any MobileDashboardDataAPI,
        canContinue: () -> Bool, current: () -> (SiteTodayState?, Date),
        publish: (SiteTodayRefreshResponse) async -> Void
    ) async throws {
        for delay in pendingDelays {
            guard canContinue() else { return }
            try await Task.sleep(for: delay)
            guard canContinue() else { return }
            let (previous, now) = current()
            let check = request(mode: .checkOnly, previous: previous, at: now)
            let response = try await api.refreshToday(siteID: siteID, request: check)
            guard canContinue() else { return }
            await publish(response)
            guard response.status == .pending else { return }
        }
    }
}
