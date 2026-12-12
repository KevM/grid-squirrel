import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@Suite("Full History presentation")
struct FullHistoryPresentationTests {
    private func access(
        _ state: HistoryAccess.State, activeDays: Int = 20, availableOn: String? = nil,
        blockedBy: HistoryAccess.Blocker? = nil, loadedBack: String? = nil
    ) -> HistoryAccess {
        HistoryAccess(
            state: state, activeDays: activeDays, daysNeeded: 14, availableOn: availableOn,
            blockedBy: blockedBy, historyStart: "2023-03-03", loadedBack: loadedBack)
    }

    private func presentation(_ access: HistoryAccess, installed: String? = "2023-03-03") -> FullHistoryPresentation {
        FullHistoryPresentation(access: access, installed: installed)
    }

    @Test func titleIsFullHistory() {
        #expect(FullHistoryPresentation.title == "Full History")
    }

    @Test func availableOffersTheLoad() {
        let shown = presentation(access(.available), installed: "2023-03-03")
        #expect(shown.statusLine == "Bring in your energy history back to Mar 2023, so Savings and Payback cover "
            + "every year. It loads in the background over a few hours.")
        #expect(shown.action == .load)
        #expect(shown.reason == nil)
    }

    @Test func availableFallsBackToTheHistoryStart() {
        #expect(presentation(access(.available), installed: nil).statusLine.contains("back to Mar 2023,"))
    }

    @Test func loadingShowsTheProgress() {
        let started = presentation(access(.loading))
        #expect(started.statusLine == "Loading history.")
        #expect(started.action == nil)
        #expect(started.accessoryDetail == "")
        let partway = presentation(access(.loading, loadedBack: "2025-06-20"))
        #expect(partway.statusLine == "Loading history, back to Jun 2025 so far.")
        #expect(partway.accessoryDetail == "Back to Jun 2025")
    }

    @Test func loadingBlockedByTeslaAsksToReconnect() {
        let shown = presentation(access(.loading, blockedBy: .tesla, loadedBack: "2025-06-20"))
        #expect(shown.statusLine == "Your full history loads after you reconnect Tesla.")
        #expect(shown.action == .reconnectTesla)
    }

    @Test func lockedCountsTheDaysAndGivesTheReason() {
        let shown = presentation(access(.locked, activeDays: 3))
        #expect(shown.statusLine == "Your full history loads once you’ve used PWUsage on 14 days. 3 so far.")
        #expect(shown.action == nil)
        #expect(shown.reason
            == "PWUsage is free, and loading years of Tesla data has a real cost, so it loads once you’re settled in.")
    }

    @Test func lockedWithTheDaysMetNamesTheDate() {
        let shown = presentation(access(.locked, availableOn: "2026-12-05"))
        #expect(shown.statusLine == "Your full history is available from Dec 5, 2026.")
        #expect(shown.action == nil)
    }

    @Test func lockedByTheRatePlanAsksForIt() {
        let shown = presentation(access(.locked, blockedBy: .ratePlan))
        #expect(shown.statusLine == "Add your rate plan to load your full history.")
        #expect(shown.action == .addRatePlan)
    }

    @Test func lockedByTeslaAsksToReconnect() {
        let shown = presentation(access(.locked, blockedBy: .tesla))
        #expect(shown.statusLine == "Your full history loads after you reconnect Tesla.")
        #expect(shown.action == .reconnectTesla)
    }

    @Test func lockedWithNoDataSaysNothing() {
        let shown = presentation(access(.locked, blockedBy: .noData))
        #expect(shown.statusLine.isEmpty)
        #expect(shown.action == nil)
    }

    @Test func coveredSaysAllIsLoaded() {
        let shown = presentation(access(.covered, loadedBack: "2023-03-03"))
        #expect(shown.statusLine == "All available history is loaded, back to Mar 3, 2023.")
        #expect(shown.action == nil)
        #expect(shown.reason == nil)
    }
}
