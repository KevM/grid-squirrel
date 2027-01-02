import Foundation
@testable import PWUsage
import PWUsageCore

extension BatteryHoldAPISpy: MobileDashboardDataAPI {
    func fetchLivePower(siteID: String) async throws -> MobileLivePowerResponse { throw URLError(.unsupportedURL) }
    func refreshToday(
        siteID: String,
        request: SiteTodayRefreshRequest
    ) async throws -> SiteTodayRefreshResponse { throw URLError(.unsupportedURL) }
    func fetchBill(siteID: String) async throws -> MobileBillResponse { throw URLError(.unsupportedURL) }
}
