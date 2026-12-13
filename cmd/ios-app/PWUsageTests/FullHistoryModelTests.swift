import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
@Suite("Full History model")
struct FullHistoryModelTests {
    private let scope = SolarForecastSiteScope(accountScopeID: "account-a", siteID: "site-1")
    private let other = SolarForecastSiteScope(accountScopeID: "account-a", siteID: "site-2")
    private var calendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        return calendar
    }

    private func access(_ state: HistoryAccess.State = .available) -> HistoryAccess {
        HistoryAccess(
            state: state, activeDays: 20, daysNeeded: 14, availableOn: nil, blockedBy: nil,
            historyStart: "2023-03-03", loadedBack: nil, progress: nil, completedAt: nil)
    }

    @Test func activationRecordsActivityAndKeepsTheState() async {
        let api = FakeFullHistoryAPI(activity: [.value(access(.available))])
        let model = FullHistoryModel(api: api, calendar: calendar)
        await model.activate(scope: scope)
        #expect(model.access?.state == .available)
        #expect(api.activityCalls == ["site-1"])
    }

    @Test func aSecondActivationWithinFifteenMinutesOnTheSameDayMakesNoCall() async {
        let clock = MutableNow(Date(timeIntervalSince1970: 1_800_000_000))
        let api = FakeFullHistoryAPI(activity: [.value(access())])
        let model = FullHistoryModel(api: api, now: { clock.now }, calendar: calendar)
        await model.activate(scope: scope)
        clock.now.addTimeInterval(14 * 60)
        await model.activate(scope: scope)
        #expect(api.activityCalls.count == 1)
        clock.now.addTimeInterval(2 * 60)
        await model.activate(scope: scope)
        #expect(api.activityCalls.count == 2)
    }

    @Test func aNewLocalDayOrAnotherSiteCallsAgain() async {
        // 23:55 GMT, then 00:05 GMT the next day: ten minutes apart, different local days.
        let clock = MutableNow(Date(timeIntervalSince1970: 1800057300))
        let api = FakeFullHistoryAPI(activity: [.value(access())])
        let model = FullHistoryModel(api: api, now: { clock.now }, calendar: calendar)
        await model.activate(scope: scope)
        clock.now.addTimeInterval(600)
        await model.activate(scope: scope)
        #expect(api.activityCalls == ["site-1", "site-1"])
        await model.activate(scope: other)
        #expect(api.activityCalls == ["site-1", "site-1", "site-2"])
    }

    @Test func anotherSiteClearsTheStateBeforeCalling() async {
        let api = FakeFullHistoryAPI(activity: [.value(access(.covered)), .failure])
        let model = FullHistoryModel(api: api, calendar: calendar)
        await model.activate(scope: scope)
        #expect(model.access?.state == .covered)
        await model.activate(scope: other)
        #expect(model.access == nil)
    }

    @Test func optInReplacesTheStateWithTheAnswer() async {
        let api = FakeFullHistoryAPI(activity: [.value(access(.available))], optIn: [.value(access(.loading))])
        let model = FullHistoryModel(api: api, calendar: calendar)
        await model.activate(scope: scope)
        await model.optIn()
        #expect(model.access?.state == .loading)
        #expect(api.optInCalls == ["site-1"])
        #expect(!model.isOptingIn)
    }

    @Test func aFailedCallKeepsTheLastState() async {
        let api = FakeFullHistoryAPI(
            activity: [.value(access(.available)), .failure], optIn: [.failure])
        let model = FullHistoryModel(api: api, calendar: calendar)
        await model.activate(scope: scope)
        await model.refresh()
        #expect(model.access?.state == .available)
        await model.optIn()
        #expect(model.access?.state == .available)
        #expect(!model.isOptingIn)
    }

    @Test func refreshIgnoresTheThrottle() async {
        let api = FakeFullHistoryAPI(activity: [.value(access(.locked)), .value(access(.available))])
        let model = FullHistoryModel(api: api, calendar: calendar)
        await model.activate(scope: scope)
        await model.refresh()
        #expect(api.activityCalls.count == 2)
        #expect(model.access?.state == .available)
    }

    @Test func signOutClearsTheState() async {
        let api = FakeFullHistoryAPI(activity: [.value(access(.available))])
        let model = FullHistoryModel(api: api, calendar: calendar)
        await model.activate(scope: scope)
        model.end()
        #expect(model.access == nil)
        await model.refresh()
        await model.optIn()
        #expect(api.activityCalls.count == 1)
        #expect(api.optInCalls.isEmpty)
    }
}

@MainActor
@Suite("Full History live refresh")
struct FullHistoryWatchTests {
    private let scope = SolarForecastSiteScope(accountScopeID: "account-a", siteID: "site-1")
    private let other = SolarForecastSiteScope(accountScopeID: "account-a", siteID: "site-2")
    private var calendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        return calendar
    }

    private func loading(_ progress: Double? = 0.4) -> HistoryAccess {
        HistoryAccess(
            state: .loading, activeDays: 20, daysNeeded: 14, availableOn: nil, blockedBy: nil,
            historyStart: "2023-03-03", loadedBack: nil, progress: progress, completedAt: nil)
    }

    private func available() -> HistoryAccess {
        HistoryAccess(
            state: .available, activeDays: 20, daysNeeded: 14, availableOn: nil, blockedBy: nil,
            historyStart: "2023-03-03", loadedBack: nil, progress: nil, completedAt: nil)
    }

    private func covered(completedAt: Date? = nil) -> HistoryAccess {
        HistoryAccess(
            state: .covered, activeDays: 400, daysNeeded: 14, availableOn: nil, blockedBy: nil,
            historyStart: "2023-03-03", loadedBack: "2023-03-03", progress: nil, completedAt: completedAt)
    }

    @Test func optingInStartsReadingWithoutAnyScreenAsking() async {
        let sleeps = SleepRecorder()
        let api = FakeFullHistoryAPI(
            activity: [.value(available())], optIn: [.value(loading(nil))],
            read: [.value(loading(0.03)), .value(covered())])
        let model = FullHistoryModel(api: api, calendar: calendar, sleep: sleeps.sleep)
        await model.activate(scope: scope)
        await model.optIn()
        await model.pollingSettled()
        #expect(sleeps.durations == [.seconds(90), .seconds(90)])
        #expect(api.readCalls == ["site-1", "site-1"])
        #expect(model.access?.state == .covered)
    }

    @Test func aLoadingSiteIsReadEvery90SecondsUntilItLeavesLoading() async {
        let sleeps = SleepRecorder()
        let api = FakeFullHistoryAPI(
            activity: [.value(loading())], read: [.value(loading(0.5)), .value(covered())])
        let model = FullHistoryModel(api: api, calendar: calendar, sleep: sleeps.sleep)
        await model.activate(scope: scope)
        await model.pollingSettled()
        #expect(sleeps.durations == [.seconds(90), .seconds(90)])
        #expect(api.readCalls == ["site-1", "site-1"])
        #expect(model.access?.state == .covered)
    }

    @Test func aSiteThatIsNotLoadingIsNotRead() async {
        let sleeps = SleepRecorder()
        let api = FakeFullHistoryAPI(activity: [.value(covered())])
        let model = FullHistoryModel(api: api, calendar: calendar, sleep: sleeps.sleep)
        await model.activate(scope: scope)
        await model.pollingSettled()
        #expect(sleeps.durations.isEmpty)
        #expect(api.readCalls.isEmpty)
    }

    @Test func aFailedReadKeepsTheLastStateAndKeepsReading() async {
        let api = FakeFullHistoryAPI(
            activity: [.value(loading(0.2))], read: [.failure, .value(covered())])
        let model = FullHistoryModel(api: api, calendar: calendar, sleep: SleepRecorder().sleep)
        await model.activate(scope: scope)
        await model.pollingSettled()
        #expect(api.readCalls.count == 2)
        #expect(model.access?.state == .covered)
    }

    @Test func aSiteChangeStopsTheReads() async {
        let box = ModelBox()
        let api = FakeFullHistoryAPI(activity: [.value(loading()), .value(covered())], read: [.value(covered())])
        let model = FullHistoryModel(api: api, calendar: calendar, sleep: { _ in
            await box.model?.activate(scope: other)
        })
        box.model = model
        await model.activate(scope: scope)
        await model.pollingSettled()
        #expect(api.readCalls.isEmpty)
        #expect(api.activityCalls == ["site-1", "site-2"])
    }

    @Test func signingOutStopsTheReads() async {
        let box = ModelBox()
        let api = FakeFullHistoryAPI(activity: [.value(loading())], read: [.value(covered())])
        let model = FullHistoryModel(api: api, calendar: calendar, sleep: { _ in
            await MainActor.run { box.model?.end() }
        })
        box.model = model
        await model.activate(scope: scope)
        await model.pollingSettled()
        #expect(api.readCalls.isEmpty)
        #expect(model.access == nil)
    }

    @Test func anotherLoadingAnswerKeepsOneReadLoop() async {
        let sleeps = SleepRecorder()
        let box = ModelBox()
        let api = FakeFullHistoryAPI(
            activity: [.value(loading(0.1)), .value(loading(0.2))], read: [.value(covered())])
        let model = FullHistoryModel(api: api, calendar: calendar, sleep: { duration in
            try await sleeps.sleep(duration)
            if sleeps.durations.count == 1 { await box.model?.refresh() }
        })
        box.model = model
        await model.activate(scope: scope)
        await model.pollingSettled()
        #expect(api.readCalls == ["site-1"])
        #expect(model.access?.state == .covered)
    }
}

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

/// Records the requested poll sleeps and returns at once. Throws after a bound so a loop bug cannot hang.
final class SleepRecorder: @unchecked Sendable {
    private let lock = NSLock()
    private var _durations: [Duration] = []

    var durations: [Duration] { lock.withLock { _durations } }

    var sleep: @Sendable (Duration) async throws -> Void {
        { [self] duration in
            let count = lock.withLock { () -> Int in
                _durations.append(duration)
                return _durations.count
            }
            if count > 10 { throw CancellationError() }
        }
    }
}

/// Lets a sleep fake reach the model it belongs to.
final class ModelBox: @unchecked Sendable {
    var model: FullHistoryModel?
}

private final class MutableNow: @unchecked Sendable {
    var now: Date
    init(_ now: Date) { self.now = now }
}
