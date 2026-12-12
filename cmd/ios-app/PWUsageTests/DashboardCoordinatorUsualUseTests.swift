import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
@Suite("Dashboard coordinator usual daily use", .serialized)
struct DashboardCoordinatorUsualUseTests {
    /// 2027-01-15 00:00 UTC. The fixture clock runs at 08:00 that day, so today is 2027-01-15.
    nonisolated private static let todayMidnight = Date(timeIntervalSince1970: 1_799_971_200)
    nonisolated private static let siteA = SolarForecastSiteScope(accountScopeID: "account", siteID: "site-a")

    @MainActor
    private final class Fixture {
        let folder = FileManager.default.temporaryDirectory
            .appendingPathComponent("usual-use-\(UUID().uuidString)")
        let history: SolarHistoryStore
        let api = AutomaticForecastAPISpy()
        let coordinator: DashboardCoordinator
        let historySync: SolarHistorySync

        init() {
            history = SolarHistoryStore(directory: folder)
            let clock = api.clock
            historySync = SolarHistorySync(history: history, api: api, now: { clock.now() })
            coordinator = DashboardCoordinator(
                siteID: "site-a", api: api, accountScopeID: "account",
                now: { clock.now() }, timerInterval: nil, history: history, historySync: historySync
            )
        }

        deinit { try? FileManager.default.removeItem(at: folder) }
    }

    /// A complete day `daysBack` days before today whose every slot reads `slotWh`, so its load is
    /// `288 * slotWh` Wh.
    private static func completeDay(daysBack: Int, slotWh: Double) -> SiteDayRecord {
        let start = Date(timeIntervalSince1970: todayMidnight.timeIntervalSince1970 - Double(daysBack) * 86_400)
        let series = [Double?](repeating: slotWh, count: 288)
        return SiteDayRecord(
            day: SolarHistoryStore.dayString(start, timeZone: .gmt), dayStart: start,
            status: .complete, fetchedAt: start,
            solarWh: series, loadWh: series, gridWh: series, batteryWh: series, batterySoc: series
        )
    }

    /// Seven complete days, one to seven days back, loads of 1 to 7 Wh per slot. Their median is 4 Wh
    /// per slot, which is 1.152 kWh.
    private static func seedSevenCompleteDays(_ history: SolarHistoryStore) async throws {
        let days = (1 ... 7).map { completeDay(daysBack: $0, slotWh: Double($0)) }
        try await history.merge(
            SiteDaysFill(timeZone: .gmt, status: .complete, historyStart: "2026-01-01", days: days),
            scope: siteA
        )
    }

    private static let sevenDayMedianKwh = 1.152

    private static func bill(siteID: String) throws -> MobileBillResponse {
        let json = #"{"version":1,"site":{"id":"\#(siteID)","name":"Home","timezone":"UTC"},"#
            + #""currentBill":{"estimatedCost":1,"currency":"USD","cycleStart":"2027-01-01T00:00:00Z","#
            + #""cycleEnd":"2027-02-01T00:00:00Z","periods":[]},"#
            + #""sources":{"calculatedAt":"2027-01-15T08:00:00Z","energyDataThrough":"2027-01-15T07:55:00Z"}}"#
        return try MobileContractDecoder.make().decode(MobileBillResponse.self, from: Data(json.utf8))
    }

    @Test("Seven complete days plus a solar-only day publish the median of the complete days")
    func publishesMedianBesideSolarOnlyDay() async throws {
        let fixture = Fixture()
        // Written before the merge: the merge rewrites the site's state file with its time zone.
        try SolarHistoryLegacyFixture.writeSolarOnlyDays(
            folder: fixture.folder, scope: Self.siteA,
            dayStarts: [Date(timeIntervalSince1970: Self.todayMidnight.timeIntervalSince1970 - 8 * 86_400)]
        )
        try await Self.seedSevenCompleteDays(fixture.history)
        fixture.coordinator.bill.response = try Self.bill(siteID: "site-a")

        await fixture.coordinator.refreshUsualDailyUse()

        let usual = try #require(fixture.coordinator.usualDailyUseKwh)
        #expect(abs(usual - Self.sevenDayMedianKwh) < 0.001)
    }

    @Test("A production history sync republishes usual daily use")
    func historySyncRefreshesUsualUse() async throws {
        let fixture = Fixture()
        fixture.coordinator.bill.response = try Self.bill(siteID: "site-a")
        await fixture.coordinator.refreshUsualDailyUse()
        #expect(fixture.coordinator.usualDailyUseKwh == nil)

        fixture.api.historyResponse = SiteDaysResponse(
            timeZone: .gmt, days: (1 ... 7).map { Self.completeDay(daysBack: $0, slotWh: Double($0)) }, nextFrom: nil
        )
        _ = await fixture.historySync.sync(scope: Self.siteA)

        for _ in 0 ..< 200 where fixture.coordinator.usualDailyUseKwh == nil {
            try await Task.sleep(for: .milliseconds(10))
        }
        let usual = try #require(fixture.coordinator.usualDailyUseKwh)
        #expect(abs(usual - Self.sevenDayMedianKwh) < 0.001)
    }

    @Test("A site change clears usual daily use before the new site's read")
    func siteChangeClears() async throws {
        let fixture = Fixture()
        try await Self.seedSevenCompleteDays(fixture.history)
        fixture.coordinator.bill.response = try Self.bill(siteID: "site-a")
        await fixture.coordinator.refreshUsualDailyUse()
        #expect(fixture.coordinator.usualDailyUseKwh != nil)

        fixture.coordinator.selectSite("site-b")

        #expect(fixture.coordinator.usualDailyUseKwh == nil)
    }

    @Test("A failed history read keeps the value already published")
    func failedReadKeepsPublishedValue() async throws {
        let fixture = Fixture()
        // A separate store seeds the folder, so the coordinator's store has not cached the site yet.
        try await Self.seedSevenCompleteDays(SolarHistoryStore(directory: fixture.folder))
        fixture.coordinator.bill.response = try Self.bill(siteID: "site-a")
        fixture.coordinator.usualDailyUseKwh = Self.sevenDayMedianKwh

        // An unreadable site file makes the store read throw.
        try Data("not json".utf8).write(
            to: fixture.folder.appendingPathComponent("\(Self.siteA.storageHash).json")
        )
        await fixture.coordinator.refreshUsualDailyUse()

        #expect(fixture.coordinator.usualDailyUseKwh == Self.sevenDayMedianKwh)
        await #expect(throws: (any Error).self) {
            try await fixture.history.flowDaysSkippingIncomplete(
                scope: Self.siteA, from: .distantPast, to: .distantFuture
            )
        }
    }
}
