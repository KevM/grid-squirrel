import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

@Suite("Whether savings cover the site's whole history")
struct SavingsHistoryCoverageTests {
    private static let zone = TimeZone(identifier: "America/Chicago") ?? .gmt
    /// Nov 18, 2025, local midnight.
    private static let firstStored = Date(timeIntervalSince1970: 1_763_445_600)

    private static func access(
        _ state: HistoryAccess.State, activeDays: Int = 20, blockedBy: HistoryAccess.Blocker? = nil
    ) -> HistoryAccess {
        HistoryAccess(
            state: state, activeDays: activeDays, daysNeeded: 14, availableOn: nil, blockedBy: blockedBy,
            historyStart: "2023-03-03", loadedBack: nil, progress: nil, completedAt: nil)
    }

    private static func coverage(_ access: HistoryAccess?) -> SavingsHistoryCoverage {
        SavingsHistoryCoverage(firstStoredDay: firstStored, fullHistory: access)
    }

    @Test("Only a covered site, or no access to show, counts as the whole history")
    func completeness() {
        #expect(Self.coverage(Self.access(.covered)) == .complete)
        #expect(Self.coverage(nil) == .complete, "Demo and signed-out sites have no access state")
        #expect(SavingsHistoryCoverage(firstStoredDay: nil, fullHistory: Self.access(.available)) == .complete)
        #expect(Self.coverage(Self.access(.loading)) == .loading(since: Self.firstStored))
        #expect(Self.coverage(Self.access(.available)) == .partial(since: Self.firstStored, line: nil, action: .load))
        #expect(Self.coverage(Self.access(.loading, blockedBy: .tesla)) == .partial(
            since: Self.firstStored, line: "Your full history loads after you reconnect Tesla.",
            action: .reconnectTesla))
        #expect(Self.coverage(Self.access(.locked, blockedBy: .ratePlan)) == .partial(
            since: Self.firstStored, line: "Add your rate plan to load your full history.", action: .addRatePlan))
        #expect(Self.coverage(Self.access(.locked, blockedBy: .noData))
            == .partial(since: Self.firstStored, line: nil, action: nil))
    }

    @Test("Lifetime is named for what it covers until the whole history is stored")
    func titlesAndNotes() {
        #expect(SavingsHistoryCoverage.complete.lifetimeTitle(timeZone: Self.zone) == "Lifetime")
        #expect(SavingsHistoryCoverage.complete.note == nil)
        let loading = Self.coverage(Self.access(.loading))
        #expect(loading.lifetimeTitle(timeZone: Self.zone) == "Since Nov 18, 2025")
        #expect(loading.note == "Your full history is loading, so this covers only the days loaded so far.")
        #expect(loading.actionTitle == nil)
        let available = Self.coverage(Self.access(.available))
        #expect(available.note
            == "This covers only part of your history. Load your full history to see your lifetime.")
        #expect(available.actionTitle == "Load History")
        let reconnect = Self.coverage(Self.access(.loading, blockedBy: .tesla))
        #expect(reconnect.note == "Your full history loads after you reconnect Tesla.")
        #expect(reconnect.actionTitle == "Reconnect Tesla")
        let ratePlan = Self.coverage(Self.access(.locked, blockedBy: .ratePlan))
        #expect(ratePlan.note == "Add your rate plan to load your full history.")
        #expect(ratePlan.actionTitle == "Add Rate Plan")
        let locked = Self.coverage(Self.access(.locked, activeDays: 3))
        #expect(locked.note == "Your full history loads once you’ve used Grid Squirrel on 14 days. 3 so far.")
        #expect(locked.actionTitle == nil)
        #expect(Self.coverage(Self.access(.locked, blockedBy: .noData)).note == nil)
    }

    @Test("Payback waits only while history that predates the stored days can still load")
    func paybackHold() {
        let costs = SystemCostsDTO(
            siteInstalled: "2023-11-14",
            solar: SystemCostDTO(installDate: nil, price: 20_000, taxCreditPercent: 30, incentives: 0)
        )
        let loading = Self.coverage(Self.access(.loading))
        #expect(loading.holdsPayback(costs: costs, timeZone: Self.zone))
        #expect(loading.paybackNote
            == "Payback appears once your full history finishes loading, so it counts every year since install.")
        let partial = Self.coverage(Self.access(.available))
        #expect(partial.holdsPayback(costs: costs, timeZone: Self.zone))
        #expect(partial.paybackNote == "Payback needs your history back to install. Load your full history to see it.")
        let nothingToLoad = Self.coverage(Self.access(.locked, blockedBy: .noData))
        #expect(!nothingToLoad.holdsPayback(costs: costs, timeZone: Self.zone),
                "Nothing more can load, so payback shows what there is")
        let locked = Self.coverage(Self.access(.locked, activeDays: 3))
        #expect(locked.holdsPayback(costs: costs, timeZone: Self.zone))
        #expect(locked.paybackNote == "Payback needs your history back to install. "
            + "Your full history loads once you’ve used Grid Squirrel on 14 days. 3 so far.")
        #expect(!SavingsHistoryCoverage.complete.holdsPayback(costs: costs, timeZone: Self.zone))
        let installedLater = SystemCostsDTO(
            siteInstalled: "2025-12-01",
            solar: SystemCostDTO(installDate: nil, price: 20_000, taxCreditPercent: 30, incentives: 0)
        )
        #expect(!loading.holdsPayback(costs: installedLater, timeZone: Self.zone),
                "Every day since install is already stored")
    }
}
