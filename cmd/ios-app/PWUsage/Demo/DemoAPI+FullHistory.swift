import Foundation
import PWUsageCore

/// The demo always shows full history as covered, so the offer and its explanation never appear.
extension DemoAPI: FullHistoryAPI {
    func recordSiteActivity(siteID _: String) async throws -> HistoryAccess? { Self.coveredAccess }

    func optInFullHistory(siteID _: String) async throws -> HistoryAccess? { Self.coveredAccess }

    func historyAccess(siteID _: String) async throws -> HistoryAccess? { Self.coveredAccess }

    private static var coveredAccess: HistoryAccess {
        HistoryAccess(
            state: .covered,
            activeDays: 365,
            daysNeeded: 7,
            availableOn: nil,
            blockedBy: nil,
            historyStart: DemoFixtures.siteInstalled,
            loadedBack: DemoFixtures.siteInstalled,
            progress: nil,
            completedAt: nil
        )
    }
}
