import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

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
