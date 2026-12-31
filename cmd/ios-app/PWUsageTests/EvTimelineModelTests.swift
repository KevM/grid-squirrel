import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
struct EvTimelineModelTests {
    private final class Stub: EvTimelineAPI {
        let value: EvTimeline
        var beforeReply: () async -> Void = {}
        init(_ value: EvTimeline) { self.value = value }
        func fetchTimeline(siteID _: String, jobID _: String) async throws -> EvTimeline {
            await beforeReply()
            return value
        }
    }

    private let model = EvTimelineModel()
    private let now = SmartShiftAnswerTests.now
    private let plan = SmartShiftAnswerTests.plan(status: "covered")
    private var api: Stub {
        Stub(.demo(plan: plan, trips: [], efficiency: 0.9, zone: .gmt, now: now))
    }

    private func request(_ generation: Int = 1, location: Int = 0,
                         status: String = "covered") -> EvTimelineModel.Request {
        .init(site: "home", account: "me", generation: generation, location: location, forecast: "v1",
              zone: TimeZone.gmt.identifier, plan: SmartShiftAnswerTests.plan(status: status), trips: [])
    }

    private func editor() -> EvTripsModel {
        EvTripsModel(api: TripsAPIStub(), siteID: "home", jobID: "car", isCurrent: { true }, onChanged: { _ in })
    }

    private final class PreviewFailure: EvPreviewAPI {
        var conflict = false
        func preview(site _: String, baseline _: EvTimeline, focus _: String,
                     edits _: [EvChargeEdit]) async throws -> EvChargePreview {
            if conflict { throw PWUsageAPIError.requestRejected(statusCode: 409, message: nil) }
            throw URLError(.notConnectedToInternet)
        }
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
        service.conflict = true
        await scenario.fetch("B", ready: ready, api: service, refresh: { refreshed += 1 })?.value
        #expect(refreshed == 1)
        #expect(scenario.state.edits.isEmpty)
        #expect(scenario.display(ready) == ready.wire)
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
        let editor = EvTripsModel(api: TripsAPIStub(), siteID: "home", jobID: "car",
                                  isCurrent: { session.isCurrent }, onChanged: { _ in })
        let slow = api
        slow.beforeReply = { session.isCurrent = false }
        let expiry = await model.load(request(), api: slow, editor: editor, now: { now }, refresh: {})
        #expect(expiry == nil)
        session.isCurrent = true
        #expect(model.current(request(), now: now) == nil)
    }

    @Test func staleTripsStayOnDailyView() async {
        let trips = TripsAPIStub()
        trips.fetchFailure = URLError(.notConnectedToInternet)
        let editor = EvTripsModel(api: trips, siteID: "home", jobID: "car", isCurrent: { true }, onChanged: { _ in })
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
    }
}
