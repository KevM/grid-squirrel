import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

@MainActor
struct EvForecastReadingTests {
    private final class Reader: EvForecastReading {
        var answer = EvPlanFixtures.forecast()
        var reads: [Bool] = []
        var syncs: [Bool] = []
        var tripReads = 0
        var failTrips = false
        var gate: WriteGate?

        func fetchEvCalendarForecast(siteID: String, syncIfStale: Bool) async throws -> EvCalendarForecast {
            reads.append(syncIfStale)
            await gate?.pass()
            return answer
        }

        func syncEvCalendar(siteID: String, force: Bool) async throws -> EvCalendarForecast {
            syncs.append(force)
            return answer
        }

        func fetchEvCalendarTrips(siteID: String) async throws -> EvCalendarTripsResponse {
            tripReads += 1
            if failTrips { throw PWUsageAPIError.invalidResponse }
            return .init(trips: [EvPlanFixtures.trip("a")], ignoredLocations: [], home: nil)
        }
    }

    private let reader = Reader()
    private let model = EvForecastModel(now: { EvPlanFixtures.date("2026-12-10T02:00:00Z") })

    private func read(_ mode: EvForecastModel.Read, bypass: Bool = false) async -> Bool {
        let session = EvForecastModel.Session(
            siteID: "site-1", api: reader, isCurrent: { true }, validate: { _ in },
            apply: { model.accept($0) })
        return await model.refresh(mode, bypassCooldown: bypass, session: session, onCooldown: {})
    }

    @Test("Saved reads skip server sync, ordinary reads cool down, explicit sync always runs")
    func modes() async {
        #expect(await read(.saved))
        #expect(!(await read(.forecast)))
        #expect(await read(.sync))
        #expect(await read(.forecast, bypass: true))
        #expect(reader.reads == [false, true])
        #expect(reader.syncs == [true])
    }

    @Test("A stale result after reset cannot replace a different home's forecast")
    func staleRead() async throws {
        let gate = WriteGate()
        reader.gate = gate
        let old = Task { await read(.forecast) }
        defer { Task { await gate.open() } }
        try await eventuallyAsync { await gate.arrivals == 1 }
        model.reset(supported: true)
        let next = EvPlanFixtures.forecast(siteID: "site-2")
        model.accept(next)
        await gate.open()
        #expect(!(await old.value))
        #expect(model.live == next)
    }

    @Test("A forecast for another home is rejected before requesting trips")
    func wrongSite() async {
        reader.answer = EvPlanFixtures.forecast(siteID: "other")
        #expect(await read(.withTrips))
        #expect(reader.tripReads == 0)
        #expect(model.live == nil)
        #expect(model.refreshFailed)
    }

    @Test("A failed trip read leaves the previous answer intact until both requests succeed")
    func tripFailure() async {
        let previous = EvPlanFixtures.forecast(generatedAt: "2026-12-10T00:00:00Z")
        model.accept(previous)
        reader.failTrips = true
        #expect(await read(.withTrips, bypass: true))
        #expect(model.live == previous)
        #expect(model.tripCache.trips.isEmpty)
        reader.failTrips = false
        #expect(await read(.withTrips, bypass: true))
        #expect(model.live == reader.answer)
        #expect(model.tripCache.trips.count == 1)
        #expect(!model.refreshFailed)
    }
}
