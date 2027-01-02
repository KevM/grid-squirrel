import Foundation
import PWUsageCore
@testable import PWUsagePresentation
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
