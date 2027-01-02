import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

@MainActor
struct SmartShiftTimelineModelTests {
    typealias EvTimelineModel = SmartShiftTimelineModel<EvTripEditor>
    typealias EvSimulationModel = SmartShiftSimulation<EvTripEditor>

    private final class Stub: EvTimelineAPI {
        let value: EvTimeline
        var failure: Error?
        var beforeReply: () async -> Void = {}
        init(_ value: EvTimeline) { self.value = value }
        func fetchTimeline(siteID _: String, jobID _: String) async throws -> EvTimeline {
            await beforeReply()
            if let failure { throw failure }
            return value
        }
    }

    private let model = EvTimelineModel()
    private let now = SmartShiftPlanFixtures.now
    private let plan = SmartShiftPlanFixtures.plan(status: "covered")
    private var api: Stub {
        Stub(.demo(plan: plan, trips: [], efficiency: 0.9, zone: .gmt, now: now))
    }

    private func request(_ generation: Int = 1, location: Int = 0,
                         status: String = "covered") -> EvTimelineModel.Request {
        .init(site: "home", account: "me", generation: generation, location: location, forecast: "v1",
              zone: TimeZone.gmt.identifier, plan: SmartShiftPlanFixtures.plan(status: status), trips: [])
    }

    private func editor() -> EvTripEditor {
        EvTripEditor(api: TripsAPIStub(), siteID: "home", jobID: "car", isCurrent: { true }, onChanged: { _ in })
    }

    private final class PreviewFailure: EvPreviewAPI {
        var status = 0
        func preview(site _: String, baseline _: EvTimeline, focus _: String,
                     edits _: [EvChargeEdit]) async throws -> EvChargePreview {
            if status > 0 { throw PWUsageAPIError.requestRejected(statusCode: status, message: nil) }
            throw URLError(.notConnectedToInternet)
        }
    }

    @Test func batteryEditBridgesTheForecastGapOnlyForTheSameCarAndHome() async throws {
        _ = await model.load(request(), api: api, editor: editor(), now: { now }, refresh: {})
        let baseline = try #require(model.current(request(), now: now))
        var edit = EvTimelineModel.TimelineSnapshot(baseline: baseline, answer: .init(headline: "Charge at home"))
        model.reset()
        let scope = EvTimelineModel.TimelineScope(job: plan.id, site: "home", account: "me",
                                                  generation: 1, location: 0)
        func snapshot(time: Date? = nil, pending: Bool = false,
                      change: (inout EvTimelineModel.TimelineScope) -> Void = { _ in }) -> EvTimelineModel.Ready? {
            var current = scope
            change(&current)
            return edit.snapshot(scope: current, now: time ?? now, pending: pending)
        }
        #expect(snapshot()?.updatingTrips == true)
        #expect(model.current(request(), now: now) == nil)
        #expect(snapshot { $0.job = "another" } == nil)
        #expect(snapshot { $0.site = "away" } == nil)
        #expect(snapshot { $0.account = "other" } == nil)
        #expect(snapshot { $0.generation = 2 } == nil)
        #expect(snapshot { $0.location = 2 } == nil)
        #expect(snapshot(time: baseline.expiry) == nil)
        edit.refreshed = true
        #expect(snapshot(pending: true) != nil)
        #expect(snapshot() == nil)
    }

    @Test func cancelledOfflineAndStalePreviews() async throws {
        _ = await model.load(request(), api: api, editor: editor(), now: { now }, refresh: {})
        let ready = try #require(model.current(request(), now: now))
        let scenario = EvSimulationModel()
        let service = PreviewFailure()
        var refreshed = 0
        let abandoned = scenario.fetch("A", ready: ready, api: service, refresh: { refreshed += 1 })
        scenario.reset()
        await abandoned?.value
        #expect(scenario.message == nil)
        await scenario.fetch("B", ready: ready, api: service, refresh: { refreshed += 1 })?.value
        #expect(scenario.message != nil)
        #expect(refreshed == 0)
        service.status = 409
        await scenario.fetch("B", ready: ready, api: service, refresh: { refreshed += 1 })?.value
        #expect(refreshed == 1)
        #expect(scenario.state.edits.isEmpty)
        #expect(scenario.display(ready) == ready.wire)
    }

    @Test func loadingWaitsForTheCurrentTimeline() async {
        let service = api
        #expect(!model.isPending(nil, now: now))
        #expect(model.isPending(request(), now: now))
        service.beforeReply = { #expect(model.isPending(request(), now: now)) }
        _ = await model.load(request(), api: service, editor: editor(), now: { now }, refresh: {})
        #expect(!model.isPending(request(), now: now))
        #expect(model.isPending(request(2), now: now))
        #expect(model.isPending(request(), now: now.addingTimeInterval(300)))
        model.reset()
        #expect(model.isPending(request(), now: now))
    }

    @Test(arguments: [404, 405, 503])
    func unavailableBaselineWaitsForExplicitRetry(_ status: Int) async {
        let service = api
        let trips = editor()
        var refreshes = 0
        _ = await model.load(request(), api: service, editor: trips, now: { now }, refresh: {})
        #expect(model.isLoaded(request()))
        service.failure = status == 503 ? PWUsageAPIError.recoverableServerError(statusCode: status)
            : PWUsageAPIError.requestRejected(statusCode: status, message: nil)
        let expiry = await model.load(request(), api: service, editor: trips, now: { now }, refresh: { refreshes += 1 })
        #expect(expiry == nil)
        #expect(model.current(request(), now: now) == nil)
        #expect(refreshes == 0)
        #expect(!model.isPending(request(), now: now))
        #expect(model.isPending(request(2), now: now))
        model.retry(request(2))
        #expect(!model.isPending(request(), now: now))
        model.retry(request())
        #expect(model.isPending(request(), now: now))
        service.failure = nil
        _ = await model.load(request(), api: service, editor: trips, now: { now }, refresh: {})
        #expect(model.current(request(), now: now) != nil)
    }

    @Test func rollbackOnlyRetiresTheMatchingBaseline() async throws {
        let trips = editor()
        _ = await model.load(request(), api: api, editor: trips, now: { now }, refresh: {})
        let old = try #require(model.current(request(), now: now))
        _ = await model.load(request(2), api: api, editor: trips, now: { now }, refresh: {})
        old.unavailable()
        let active = try #require(model.current(request(2), now: now))
        let scenario = EvSimulationModel()
        let service = PreviewFailure()
        service.status = 404
        await scenario.fetch("charge-0", ready: active, api: service, refresh: {
            Issue.record("Unexpected retry")
        })?.value
        #expect(!model.isLoaded(request(2)))
        #expect(!model.isPending(request(2), now: now))
        #expect(scenario.focus == nil)
        #expect(trips.trips == active.joined)
    }

    @Test func newestRequestWins() async {
        let slow = api
        slow.beforeReply = {
            _ = await model.load(request(2), api: api, editor: editor(), now: { now }, refresh: {})
        }
        _ = await model.load(request(), api: slow, editor: editor(), now: { now }, refresh: {})
        #expect(model.current(request(), now: now) == nil)
        #expect(model.current(request(2), now: now) != nil)
        #expect(model.current(request(2, location: 1), now: now) == nil)
        #expect(model.current(request(2), now: now.addingTimeInterval(300)) == nil)
        model.reset()
        #expect(model.current(request(2), now: now) == nil)
    }

    @Test func accessLostBeforeReply() async {
        let session = TripsSession()
        let editor = EvTripEditor(api: TripsAPIStub(), siteID: "home", jobID: "car",
                                  isCurrent: { session.isCurrent }, onChanged: { _ in })
        let slow = api
        slow.beforeReply = { session.isCurrent = false }
        let expiry = await model.load(request(), api: slow, editor: editor, now: { now }, refresh: {})
        #expect(expiry == nil)
        session.isCurrent = true
        #expect(model.current(request(), now: now) == nil)
    }

    @Test func staleTripsLeaveTheOutlookUnavailable() async {
        let trips = TripsAPIStub()
        trips.fetchFailure = URLError(.notConnectedToInternet)
        let editor = EvTripEditor(api: trips, siteID: "home", jobID: "car", isCurrent: { true }, onChanged: { _ in })
        let expiry = await model.load(request(), api: api, editor: editor, now: { now }, refresh: {})
        #expect(expiry == nil)
        #expect(model.current(request(), now: now) == nil)
    }

    @Test func mismatchRefreshesOnce() async {
        var count = 0
        for _ in 0 ..< 2 {
            _ = await model.load(request(status: "planned"), api: api, editor: editor(), now: { now },
                                 refresh: { count += 1 })
        }
        #expect(count == 1)
        #expect(model.current(request(status: "planned"), now: now) == nil)
        let stale = request(status: "planned")
        model.retry(stale)
        _ = await model.load(stale, api: api, editor: editor(), now: { now }, refresh: { count += 1 })
        #expect(count == 2)
        model.reset()
        _ = await model.load(stale, api: api, editor: editor(), now: { now }, refresh: { count += 1 })
        #expect(count == 3)
    }

    @Test func liveRequestRequiresMatchingFreshForecast() {
        let forecast = EvPlanFixtures.forecast(siteID: "home", vehicles: [plan])
        func live(_ value: EvCalendarForecast, before: [String: String] = [:]) -> EvTimelineModel.Request? {
            .live(scope: .init(job: plan.id, site: "home", account: "me", generation: 1, location: 2),
                  forecast: value,
                  plan: plan, beforeEdit: before, trips: [])
        }
        #expect(live(forecast)?.location == 2)
        #expect(live(forecast, before: [plan.id: forecast.generatedAt]) == nil)
        #expect(live(forecast, before: ["other": forecast.generatedAt]) != nil)
        #expect(live(EvPlanFixtures.forecast(siteID: "away", vehicles: [plan])) == nil)
        #expect(live(EvPlanFixtures.forecast(siteID: "home", vehicles: [])) == nil)
        #expect(live(EvPlanFixtures.forecast(siteID: "home", vehicles: [plan], hasStaleTripEstimates: true)) == nil)
    }

    @Test func expiryOfOldWatchCannotResetReplacement() async {
        let active = editor()
        await model.watch(request(), api: api, editor: active, now: { now }, sleep: { delay in
            #expect(delay > .zero)
            _ = await model.load(request(2), api: api, editor: active, now: { now }, refresh: {})
        }, refresh: {})
        #expect(model.isLoaded(request(2)))
    }
}
