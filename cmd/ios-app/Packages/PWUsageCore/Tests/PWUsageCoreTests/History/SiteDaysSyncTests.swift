import Foundation
import PWUsageCore
@testable import PWUsageHistory
import Testing

@Suite("Site days synchronization")
struct SiteDaysSyncTests {
    @Test("Half-hour daylight-saving transition days decode and synchronize", arguments: ["2026-04-05", "2026-10-04"])
    func halfHourTransitionSynchronizes(day: String) async throws {
        let isFallBack = day == "2026-04-05"
        let start = isFallBack ? "2026-04-04T13:00:00Z" : "2026-10-03T13:30:00Z"
        let expectedSlots = isFallBack ? 294 : 282
        let response = try SiteDaysFixture.decode(day: day, start: start, slotCount: expectedSlots)
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = SolarHistoryStore(directory: folder)
        let scope = SolarForecastSiteScope(accountScopeID: "account", siteID: "lord-howe")
        let dayStart = try #require(ISO8601DateFormatter().date(from: start))

        let result = try await store.sync(
            scope: scope, api: DecodedHistoryAPI(response: response), now: dayStart.addingTimeInterval(86400)
        )

        #expect(result == .synced(timeZone: try #require(TimeZone(identifier: "Australia/Lord_Howe"))))
        let samples = try await store.samples(scope: scope)
        #expect(samples.count == expectedSlots)
        #expect(samples.first?.timestamp == dayStart)
        #expect(samples.last?.timestamp == dayStart.addingTimeInterval(Double(expectedSlots - 1) * 300))
    }
}

private struct DecodedHistoryAPI: SiteDaysAPI {
    let response: SiteDaysResponse

    func fetchSiteDays(
        siteID: String, from: String, changedSince: Date?
    ) async throws -> SiteDaysResponse { response }
}
