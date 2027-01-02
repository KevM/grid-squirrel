import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

@Suite("Full History presentation")
struct FullHistoryPresentationTests {
    private func access(
        _ state: HistoryAccess.State, activeDays: Int = 20, availableOn: String? = nil,
        blockedBy: HistoryAccess.Blocker? = nil, loadedBack: String? = nil,
        progress: Double? = nil, completedAt: Date? = nil
    ) -> HistoryAccess {
        HistoryAccess(
            state: state, activeDays: activeDays, daysNeeded: 14, availableOn: availableOn,
            blockedBy: blockedBy, historyStart: "2023-03-03", loadedBack: loadedBack,
            progress: progress, completedAt: completedAt)
    }

    private func presentation(_ access: HistoryAccess, installed: String? = "2023-03-03") -> FullHistoryPresentation {
        FullHistoryPresentation(access: access, installed: installed)
    }

    @Test func progressAndReconnectAreMutuallyExclusive() {
        let loading = access(.loading, progress: 0.25)
        #expect(FullHistoryRow(access: loading, installed: nil, notice: nil).showsProgress)
        let accessory = FullHistoryAccessoryContent(
            access: loading, installed: nil, isOfferDismissed: true, finishNotice: nil
        )
        #expect(accessory?.accessibilityLabel == "Loading history. About 25% done")
        let blocked = access(.loading, blockedBy: .tesla)
        let row = FullHistoryRow(access: blocked, installed: nil, notice: nil)
        #expect(!row.showsProgress)
        #expect(row.copy.action?.title == "Reconnect Tesla")
        #expect(FullHistoryAccessoryContent(
            access: blocked, installed: nil, isOfferDismissed: false, finishNotice: nil
        ) == nil)
    }

    @Test func finishIsSharedBetweenTheTabAndTheRow() {
        let notice = FullHistoryFinishNotice(text: "Loaded", completedAt: .now)
        let covered = access(.covered, completedAt: notice.completedAt)
        let row = FullHistoryRow(access: covered, installed: nil, notice: notice)
        let accessory = FullHistoryAccessoryContent(
            access: covered, installed: nil, isOfferDismissed: true, finishNotice: notice
        )
        #expect(row.statusLine == notice.text)
        #expect(accessory?.detail == row.statusLine)
        #expect(accessory?.kind == .done)
        #expect(!row.showsProgress)
    }

    @Test func titleIsFullHistory() {
        #expect(FullHistoryPresentation.title == "Full History")
    }

    @Test func availableOffersTheLoad() {
        let shown = presentation(access(.available), installed: "2023-03-03")
        #expect(shown.statusLine == "Bring in your energy history back to Mar 2023, so Savings and Payback cover "
            + "every year. It loads in the background and can take up to a day.")
        #expect(shown.action == .load)
        #expect(shown.reason == nil)
    }

    @Test func availableFallsBackToTheHistoryStart() {
        #expect(presentation(access(.available), installed: nil).statusLine.contains("back to Mar 2023,"))
    }

    @Test func loadingWithoutAStartedWalkHasNoPercentage() {
        let started = presentation(access(.loading, progress: nil))
        #expect(started.statusLine == "Loading history.\nThis can take up to a day.")
        #expect(started.action == nil)
        #expect(started.accessoryDetail == "")
    }

    @Test func loadingShowsThePercentageDone() {
        let partway = presentation(access(.loading, progress: 0.4))
        #expect(partway.statusLine == "Loading history, about 40% done.\nThis can take up to a day.")
        #expect(partway.accessoryDetail == "About 40% done")
        #expect(partway.action == nil)
    }

    @Test func loadingShowsAtLeastOnePercent() {
        #expect(presentation(access(.loading, progress: 0.001)).accessoryDetail == "About 1% done")
    }

    @Test func accessoryDetailIsOnlyTheProgress() {
        #expect(presentation(access(.available, loadedBack: "2025-06-20")).accessoryDetail == "")
        #expect(presentation(access(.covered, loadedBack: "2025-06-20")).accessoryDetail == "")
    }

    @Test func loadingBlockedByTeslaAsksToReconnect() {
        let shown = presentation(access(.loading, blockedBy: .tesla, loadedBack: "2025-06-20"))
        #expect(shown.statusLine == "Your full history loads after you reconnect Tesla.")
        #expect(shown.action == .reconnectTesla)
    }

    @Test func lockedCountsTheDaysAndGivesTheReason() {
        let shown = presentation(access(.locked, activeDays: 3))
        #expect(shown.statusLine == "Your full history loads once you’ve used Grid Squirrel on 14 days. 3 so far.")
        #expect(shown.action == nil)
        #expect(shown.reason
            == "Grid Squirrel is free, and loading years of Tesla data has a real cost, "
            + "so it loads once you’re settled in.")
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

    @Test func aFinishedWalkHasTheFinishNotice() {
        let finished = Date(timeIntervalSince1970: 1_796_889_600)
        let shown = presentation(access(.covered, loadedBack: "2023-03-03", completedAt: finished))
        #expect(shown.doneNotice == "All your history is loaded, back to Mar 2023.")
    }

    @Test func noFinishNoticeWithoutAFinishedWalk() {
        #expect(presentation(access(.covered, loadedBack: "2023-03-03")).doneNotice == nil)
        let finished = Date(timeIntervalSince1970: 1_796_889_600)
        #expect(presentation(access(.loading, completedAt: finished)).doneNotice == nil)
    }
}

@Suite("Full History accessory kind")
struct FullHistoryAccessoryKindTests {
    private func access(_ state: HistoryAccess.State, blockedBy: HistoryAccess.Blocker? = nil) -> HistoryAccess {
        HistoryAccess(
            state: state, activeDays: 20, daysNeeded: 14, availableOn: nil, blockedBy: blockedBy,
            historyStart: "2023-03-03", loadedBack: nil, progress: nil, completedAt: nil)
    }

    private let notice = FullHistoryFinishNotice(
        text: "All your history is loaded, back to Mar 2023.", completedAt: Date(timeIntervalSince1970: 0))

    @Test func availableOffersUnlessDismissed() {
        #expect(FullHistoryAccessoryKind.resolve(
            access(.available), isOfferDismissed: false, finishNotice: nil) == .offer)
        #expect(FullHistoryAccessoryKind.resolve(
            access(.available), isOfferDismissed: true, finishNotice: nil) == nil)
    }

    @Test func loadingShowsUnlessTeslaNeedsReconnecting() {
        #expect(FullHistoryAccessoryKind.resolve(
            access(.loading), isOfferDismissed: false, finishNotice: nil) == .loading)
        #expect(FullHistoryAccessoryKind.resolve(
            access(.loading, blockedBy: .tesla), isOfferDismissed: false, finishNotice: nil) == nil)
    }

    @Test func aFinishNoticeOnlyShowsAsDoneOnceCovered() {
        #expect(FullHistoryAccessoryKind.resolve(
            access(.loading), isOfferDismissed: false, finishNotice: notice) == .loading)
    }

    @Test func aDueFinishNoticeShowsAsDone() {
        #expect(FullHistoryAccessoryKind.resolve(
            access(.covered), isOfferDismissed: false, finishNotice: notice) == .done)
    }

    @Test func nothingElseShowsAnAccessory() {
        #expect(FullHistoryAccessoryKind.resolve(access(.covered), isOfferDismissed: false, finishNotice: nil) == nil)
        #expect(FullHistoryAccessoryKind.resolve(access(.locked), isOfferDismissed: false, finishNotice: nil) == nil)
    }
}
