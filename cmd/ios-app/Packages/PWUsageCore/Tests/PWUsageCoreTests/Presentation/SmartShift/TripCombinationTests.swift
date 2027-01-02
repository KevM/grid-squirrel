import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

@MainActor
struct TripCombinationTests {
    typealias EvTimelineModel = SmartShiftTimelineModel<EvTripEditor>

    private final class TimelineAPI: EvTimelineAPI {
        init(wire: EvTimeline) { self.wire = wire }
        let wire: EvTimeline
        func fetchTimeline(siteID _: String, jobID _: String) async throws -> EvTimeline { wire }
    }

    private let now = SmartShiftPlanFixtures.now

    private func trip(_ id: Int, usage: Double, linked: Bool = false, refreshed: Bool = false) -> EvTripForecast {
        let hour = id == 1 ? 13 : 19
        let day = id == 0 ? "2026-12-17" : "2026-12-18"
        return EvTripForecast(id: refreshed ? id + 10 : id, subscriptionId: "sub", vehicleJobId: "car",
                              eventUidHash: "event-\(id)",
                              date: day, startAt: "\(day)T\(hour):00:00Z",
                              endAt: "\(day)T\(hour):30:00Z", displayTitle: "Event \(id)",
                              distanceMiles: usage * 2, estimatedWallKwh: usage, chainedFromPrevious: linked,
                              excluded: false)
    }

    private func request(start: String?) -> EvTimelineModel.Request {
        let charge = start.map {
            EvPlannedChargeSession(startAt: $0, endAt: "2026-12-17T23:30:00Z", deadlineAt: "2026-12-18T12:00:00Z",
                                   wallKwh: 17, fromSocPct: 53, toSocPct: 70, periodName: "Daytime",
                                   estimatedCost: 0.44, baselineCost: 1, estimatedSavings: 0.56,
                                   usesExportCushion: true, exportCushionKwh: 17, gridKwh: 0,
                                   coveredThroughDate: "2026-12-18")
        }
        let plan = EvVehicleChargePlan(
            vehicleJobId: "car", vehicleName: "Car", capacityKwh: 80, targetStateOfCharge: 85, comfortFloorPct: 20,
            estimatedSoc: EvVehicleCurrentSoc(socPct: 80, source: "estimate", confidence: "high",
                                              recordedAt: "2026-12-17T18:00:00Z"),
            status: charge == nil ? "covered" : "ok", total10DayWallKwh: 45, coveredDays: 3,
            dailyTotals: [], charge1: charge)
        return .init(site: "home", account: "me", generation: 1, location: 0, forecast: start ?? "covered",
                     zone: "GMT", plan: plan, trips: [])
    }

    @Test("Combine compares driving even when the starting charge changes", arguments: [true, false])
    func combined(removesCharge: Bool) async throws {
        let service = TripsAPIStub()
        let editor = EvTripEditor(api: service, siteID: "home", jobID: "car", isCurrent: { true }, onChanged: { _ in })
        let model = EvTimelineModel()
        func load(_ request: EvTimelineModel.Request) async throws -> EvTimeline {
            let wire = EvTimeline.demo(plan: request.plan, trips: service.trips, efficiency: 0.8, zone: .gmt, now: now)
            _ = await model.load(request, api: TimelineAPI(wire: wire), editor: editor, now: { now }, refresh: {})
            return try #require(model.current(request, now: now)).wire
        }
        service.trips = [trip(0, usage: 27), trip(1, usage: 14), trip(2, usage: 31)]
        let before = try await load(request(start: "2026-12-17T21:29:00Z"))
        #expect(before.points.last?.afterPct == 25)
        editor.toggleCombined(editor.trips[2])
        await editor.waitUntilIdle()
        #expect(editor.undoMessage == "Trips combined")
        let deadline = try #require(editor.undoDeadline)
        service.trips = [trip(0, usage: 27, refreshed: true), trip(1, usage: 7, refreshed: true),
                         trip(2, usage: 25, linked: true, refreshed: true)]
        let after = try await load(request(start: removesCharge ? nil : "2026-12-17T22:00:00Z"))
        #expect(after.points.last?.afterPct == (removesCharge ? 21 : 38))
        #expect(editor.undoMessage == "Trips combined · 13% battery saved")
        #expect(editor.undoDetail == (removesCharge ? "Thursday’s charge is no longer needed." : nil))
        #expect(editor.undoDeadline == deadline)
        editor.undoChange()
        await editor.waitUntilIdle()
        #expect(!editor.trips[2].chainedFromPrevious)
        #expect(editor.undoMessage == nil)
        #expect(editor.undoDetail == nil)
    }
}
