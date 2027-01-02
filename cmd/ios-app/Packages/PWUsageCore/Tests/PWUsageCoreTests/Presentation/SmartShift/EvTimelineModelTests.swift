import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

@MainActor
struct EvTimelineModelTests {
    typealias EvTimelineModel = SmartShiftTimelineModel<EvTripEditor>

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
    private func request(_ generation: Int = 1, location: Int = 0,
                         status: String = "covered") -> EvTimelineModel.Request {
        .init(site: "home", account: "me", generation: generation, location: location, forecast: "v1",
              zone: TimeZone.gmt.identifier, plan: SmartShiftPlanFixtures.plan(status: status), trips: [])
    }

    @Test func joinShowsImmediatelyAndReusesOnlyMatchingMutationTrips() async throws {
        let service = TripsAPIStub()
        service.trips = [EvPlanFixtures.trip("first", id: 1, day: "2026-12-18", job: "car"),
                         EvPlanFixtures.trip("second", id: 2, day: "2026-12-18", hour: 17, job: "car")]
        let editor = EvTripEditor(api: service, siteID: "home", jobID: "car", isCurrent: { true }, onChanged: { _ in })
        let wire = Stub(.demo(plan: plan, trips: service.trips, efficiency: 0.9, zone: .gmt, now: now))
        _ = await model.load(request(), api: wire, editor: editor, now: { now }, refresh: {})
        let original = try #require(model.current(request(), now: now))
        editor.toggleCombined(editor.trips[1])
        let editing = try #require(model.editingSnapshot(request(), now: now, checking: false))
        let rows = editing.days.flatMap(\.events).map(ChargeRow.event)
        #expect(TimelineGroup.rows(rows, trips: original.joined).count == 2)
        #expect(TimelineGroup.rows(rows, trips: editing.editor.trips).count == 1)
        #expect(editing.updatingTrips)
        #expect(editing.editor.trips[1].chainedFromPrevious)
        #expect(!original.joined[1].chainedFromPrevious)
        #expect(model.editingSnapshot(request(2), now: now, checking: false) == nil)
        #expect(model.editingSnapshot(request(), now: original.expiry, checking: false) == nil)
        await editor.waitUntilIdle()
        let next = EvTimelineModel.Request(site: "home", account: "me", generation: 1, location: 0,
                                           forecast: EvPlanFixtures.forecast().generatedAt,
                                           zone: TimeZone.gmt.identifier, plan: plan, trips: [])
        #expect(model.editingSnapshot(next, now: now, checking: false) != nil)
        let updated = Stub(.demo(plan: plan, trips: editor.trips, efficiency: 0.9, zone: .gmt, now: now))
        _ = await model.load(next, api: updated, editor: editor, now: { now }, refresh: {})
        #expect(service.fetchCount == 1)
        // This stub links the trips without changing their driving estimates.
        #expect(editor.undoMessage == "Trips combined")
        #expect(editor.undoDetail == nil)
        #expect(model.current(next, now: now)?.joined == editor.trips)
        #expect(model.editingSnapshot(next, now: now, checking: false) == nil)
        _ = await model.load(request(), api: updated, editor: editor, now: { now }, refresh: {})
        #expect(service.fetchCount == 2)
    }

    @Test(arguments: [true, false])
    func replacingTripIDsKeepsEveryCardDuringRecalculation(combine: Bool) async throws {
        let service = TripsAPIStub()
        func trips(_ firstID: Int, combined: Bool) -> [EvTripForecast] {
            [EvPlanFixtures.trip("first", id: firstID, day: "2026-12-18", job: "car"),
             EvPlanFixtures.trip("second", id: firstID + 1, day: "2026-12-18", hour: 17,
                                 job: "car", chained: combined)]
        }
        service.trips = trips(1, combined: !combine)
        let editor = EvTripEditor(api: service, siteID: "home", jobID: "car", isCurrent: { true }, onChanged: { _ in })
        func load() async throws -> EvTimelineModel.Ready {
            let api = Stub(.demo(plan: plan, trips: service.trips, efficiency: 0.9, zone: .gmt, now: now))
            _ = await model.load(request(), api: api, editor: editor, now: { now }, refresh: {})
            return try #require(model.current(request(), now: now))
        }
        func rows(_ ready: EvTimelineModel.Ready) -> [ChargeRow] {
            SmartShiftSimulation<EvTripEditor>().outlook(ready).sections.flatMap(\.rows)
        }
        let original = try await load()
        let keys = rows(original).map(\.id)
        #expect(keys.count == 2)
        service.holdMutations = true
        editor.toggleCombined(editor.trips[1])
        try await eventually { service.heldCount == 1 }
        service.trips = trips(101, combined: combine)
        service.releaseMutations()
        await editor.waitUntilIdle()
        let updating = try #require(model.editingSnapshot(request(), now: now, checking: false))
        let outlook = SmartShiftSimulation<EvTripEditor>().outlook(updating)
        let destination = try #require(outlook.destination(for: editor.trips[1].stableKey))
        #expect(outlook.tripKey(for: destination.key) == editor.trips[1].stableKey)
        #expect(outlook.destination(for: "deleted") == nil)
        #expect(outlook.tripKey(for: nil) == nil)
        let interim = rows(updating)
        #expect(interim.map(\.id) == keys)
        let ids = interim.compactMap { row -> Int? in
            guard case let .event(point) = row else { return nil }
            return point.tripId
        }
        #expect(ids == [101, 102])
        #expect(original.wire.points.compactMap(\.tripId) == [1, 2])
        #expect(TimelineGroup.rows(interim, trips: editor.trips).count == (combine ? 1 : 2))
        let latest = try await load()
        #expect(rows(latest).map(\.id) == keys)
    }
}
