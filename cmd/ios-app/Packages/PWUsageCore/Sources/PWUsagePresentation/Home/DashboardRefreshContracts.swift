import Foundation
import PWUsageCore

@MainActor
protocol MobileDashboardDataAPI: Sendable {
    func fetchLivePower(siteID: String) async throws -> MobileLivePowerResponse
    func refreshToday(siteID: String, request: SiteTodayRefreshRequest) async throws -> SiteTodayRefreshResponse
    func fetchBill(siteID: String) async throws -> MobileBillResponse
}

/// What asked for a refresh, for both endpoints. Every call site must state
/// which one it is, because only an explicit request bypasses the
/// elapsed-time cadences: both of the first two also skip the live cadence,
/// not just the bill's. Only `.userGesture`, a person asking, also makes the
/// server import today's history; the app asking for itself uses
/// `.automaticRecovery`.
enum DashboardRefreshTrigger {
    case userGesture, automaticRecovery, screenAppearance, scheduled

    var skipsCadence: Bool { self == .userGesture || self == .automaticRecovery }
}

struct SiteTodayState: Equatable, Sendable {
    var timeZone: TimeZone
    var localDate: String
    var status: MobileHistoryRefreshStatus
    var day: SiteDayRecord?
    var etag: String?
    var checkedAt: Date
}
