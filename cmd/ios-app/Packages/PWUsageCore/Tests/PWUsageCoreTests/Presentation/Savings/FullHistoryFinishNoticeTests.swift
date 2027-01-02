import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

@MainActor
@Suite("Full History finish notice")
struct FullHistoryFinishNoticeTests {
    private let scope = SolarForecastSiteScope(accountScopeID: "account-a", siteID: "site-1")
    private let now = Date(timeIntervalSince1970: 1_800_000_000)
    private var calendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        return calendar
    }

    private func covered(completedAt: Date?) -> HistoryAccess {
        HistoryAccess(
            state: .covered, activeDays: 400, daysNeeded: 14, availableOn: nil, blockedBy: nil,
            historyStart: "2023-03-03", loadedBack: "2023-03-03", progress: nil, completedAt: completedAt)
    }

    private func freshDefaults() -> UserDefaults {
        UserDefaults(suiteName: "FullHistoryFinishNoticeTests-\(UUID().uuidString)") ?? .standard
    }

    @Test func aDueFinishIsLatchedButNotMarkedSeenUntilShown() async {
        let defaults = freshDefaults()
        let finish = now.addingTimeInterval(-86_400)
        let api = FakeFullHistoryAPI(activity: [.value(covered(completedAt: finish))])
        let model = FullHistoryModel(
            api: api, now: { now }, calendar: calendar, sleep: SleepRecorder().sleep, defaults: defaults)
        await model.activate(scope: scope)
        #expect(model.finishNotice?.text == "All your history is loaded, back to Mar 2023.")
        #expect(model.finishNotice?.completedAt == finish)
        #expect(defaults.object(forKey: "fullHistory.doneSeen.site-1") == nil)
        model.markFinishNoticeSeen()
        #expect(defaults.object(forKey: "fullHistory.doneSeen.site-1") as? Date == finish)
    }

    @Test func aLatchedFinishNotShownIsOwedAgainOnTheNextLaunch() async {
        let defaults = freshDefaults()
        let finish = now.addingTimeInterval(-86_400)
        let api = FakeFullHistoryAPI(activity: [.value(covered(completedAt: finish))])
        let first = FullHistoryModel(
            api: api, now: { now }, calendar: calendar, sleep: SleepRecorder().sleep, defaults: defaults)
        await first.activate(scope: scope)
        let relaunched = FullHistoryModel(
            api: api, now: { now }, calendar: calendar, sleep: SleepRecorder().sleep, defaults: defaults)
        await relaunched.activate(scope: scope)
        #expect(relaunched.finishNotice != nil)
    }

    @Test func aShownFinishIsNotOwedAgain() async {
        let defaults = freshDefaults()
        let finish = now.addingTimeInterval(-86_400)
        let api = FakeFullHistoryAPI(activity: [.value(covered(completedAt: finish))])
        let first = FullHistoryModel(
            api: api, now: { now }, calendar: calendar, sleep: SleepRecorder().sleep, defaults: defaults)
        await first.activate(scope: scope)
        first.markFinishNoticeSeen()
        let relaunched = FullHistoryModel(
            api: api, now: { now }, calendar: calendar, sleep: SleepRecorder().sleep, defaults: defaults)
        await relaunched.activate(scope: scope)
        #expect(relaunched.finishNotice == nil)
    }

    @Test func aFinishAlreadySeenOnThisDeviceDoesNotShowAgain() async {
        let defaults = freshDefaults()
        let finish = now.addingTimeInterval(-86_400)
        defaults.set(finish, forKey: "fullHistory.doneSeen.site-1")
        let api = FakeFullHistoryAPI(activity: [.value(covered(completedAt: finish))])
        let model = FullHistoryModel(
            api: api, now: { now }, calendar: calendar, sleep: SleepRecorder().sleep, defaults: defaults)
        await model.activate(scope: scope)
        #expect(model.finishNotice == nil)
    }

    @Test func aFinishOlderThanThirtyDaysIsNotAnnounced() async {
        let defaults = freshDefaults()
        let finish = now.addingTimeInterval(-31 * 86_400)
        let api = FakeFullHistoryAPI(activity: [.value(covered(completedAt: finish))])
        let model = FullHistoryModel(
            api: api, now: { now }, calendar: calendar, sleep: SleepRecorder().sleep, defaults: defaults)
        await model.activate(scope: scope)
        #expect(model.finishNotice == nil)
        #expect(defaults.object(forKey: "fullHistory.doneSeen.site-1") == nil)
    }

    @Test func coveredWithoutAFinishedWalkIsNotAnnounced() async {
        let api = FakeFullHistoryAPI(activity: [.value(covered(completedAt: nil))])
        let model = FullHistoryModel(
            api: api, now: { now }, calendar: calendar, sleep: SleepRecorder().sleep, defaults: freshDefaults())
        await model.activate(scope: scope)
        #expect(model.finishNotice == nil)
    }

    @Test func dismissingClearsTheNoticeAndASiteChangeClearsIt() async {
        let api = FakeFullHistoryAPI(activity: [.value(covered(completedAt: now))])
        let model = FullHistoryModel(
            api: api, now: { now }, calendar: calendar, sleep: SleepRecorder().sleep, defaults: freshDefaults())
        await model.activate(scope: scope)
        #expect(model.finishNotice != nil)
        model.dismissFinishNotice()
        #expect(model.finishNotice == nil)
        await model.refresh()
        #expect(model.finishNotice == nil)
        model.end()
        #expect(model.finishNotice == nil)
    }
}
