import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

@MainActor
struct EvCalendarEditSessionTests {
    private let api = EvCalendarSettingsAPIStub()
    private let edit = EvCalendarEditSession()

    private func loaded() async -> EvCalendarSettingsModel {
        api.subscriptions = [.init(id: "one", siteId: "site-1", label: "Home", urlHost: "example.com",
                                   taggedOnly: false, maxRoundTripMiles: 100)]
        let model = EvCalendarSettingsModelTests().makeModel(api: api)
        await model.load()
        return model
    }

    @Test func failedRemovalLeavesDraftAvailableForRetry() async {
        let model = await loaded()
        edit.fields = EvCalendarFields(label: "Changed")
        api.failure = URLError(.notConnectedToInternet)
        #expect(await !edit.remove("one", in: model))
        #expect(edit.errorMessage != nil)
        #expect(edit.fields?.label == "Changed")
        api.failure = nil
        #expect(await edit.remove("one", in: model))
        #expect(edit.finish("one", in: model) == nil)
        #expect(api.calls == [.fetch, .delete(id: "one"), .delete(id: "one")])
    }

    @Test func leavingCapturesTheDraftBeforeTheViewResets() async throws {
        let model = await loaded()
        edit.fields = EvCalendarFields(label: "Changed")
        let save = try #require(edit.finish("one", in: model))
        edit.fields = nil
        #expect(await save.value == nil)
        #expect(model.subscriptions.first?.label == "Changed")
    }

    @Test func syncClearsTheEditErrorAndSavesTheLatestDraft() async {
        let model = await loaded()
        edit.fields = EvCalendarFields(label: "Changes")
        api.failure = URLError(.notConnectedToInternet)
        await edit.save("one", in: model)
        #expect(edit.errorMessage != nil)
        api.failure = nil
        edit.fields?.label = "Final"
        await edit.sync("one", in: model)
        #expect(edit.errorMessage == nil)
        #expect(model.subscriptions.first?.label == "Final")
    }

    @Test func onlyTheCheckedLinkCanBeSubmitted() async {
        let model = await loaded()
        let draft = EvCalendarAddDraft(checker: CalendarLinkChecker(fetcher: FakeFeedFetcher(), debounce: {}))
        draft.link = "webcal://example.com/cal.ics"
        await draft.checker.task?.value
        #expect(draft.canAdd(to: model))
        api.failure = URLError(.notConnectedToInternet)
        #expect(await !draft.submit(to: model))
        #expect(draft.errorMessage != nil)
        draft.link = ""
        #expect(draft.errorMessage == nil)
        #expect(await !draft.submit(to: model))
        #expect(api.calls.count == 2)
    }

    @Test func progressWinsOverErrorsAndAdviceStaysWithItsHome() async {
        let model = await loaded()
        let forecast = EvCalendarForecast(
            siteId: "other", timeZone: "UTC", currencyCode: "USD", hasCalendars: true, subscriptions: [],
            calendarAdvice: "Check calendar", vehicles: [], billSummary: EvFixtures.forecast(vehicles: []).billSummary,
            generatedAt: "2026-12-10T01:00:00Z")
        #expect(model.footer(updatingTrips: false, refreshFailed: false, forecast: forecast) == .none)
        #expect(model.footer(updatingTrips: false, refreshFailed: true, forecast: nil)
            == .message(EvCalendarSettingsModel.refreshFailure))
        api.failure = URLError(.notConnectedToInternet)
        _ = await model.delete("one")
        #expect(model.footer(updatingTrips: false, refreshFailed: true, forecast: nil) == .none)
        #expect(model.footer(updatingTrips: true, refreshFailed: true, forecast: nil) == .updating)
    }

    @Test func distinguishesUnscannedAndUnmatchedTags() {
        #expect(EvCalendarEditSession.tags(nil) == "Sync to check")
        #expect(EvCalendarEditSession.tags([]) == "No matches")
        #expect(EvCalendarEditSession.tags(["car", "truck"]) == "#car #truck")
    }
}
