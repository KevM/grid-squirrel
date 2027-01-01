import Foundation
import Observation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
@Suite("Charging forecast lifecycle")
struct EvForecastModelTests {
    let clock = TestClock("2026-12-10T11:00:00Z")
    let expired = EvPlanFixtures.forecast(vehicles: [
        EvPlanFixtures.plan(jobID: "car-1", chargeEndAt: "2026-12-10T10:00:00Z")
    ])

    @Test("Losing the verified session releases an expiry for the next refresh")
    func expiryRetry() async {
        let model = EvForecastModel(now: { clock.date })
        model.accept(expired, scope: nil)
        await model.refreshExpired(isCurrent: { false }, refresh: { false })
        #expect(model.handledExpiry == nil)
        await confirmation("The recovered session retries once") { retried in
            for _ in 0 ..< 2 {
                await model.refreshExpired(isCurrent: { true }, refresh: {
                    retried()
                    return true
                })
            }
        }
        #expect(model.refreshFailed)
    }

    @Test("A late cancellation cannot release the next home's identical expiry")
    func expiryAfterReset() async throws {
        let model = EvForecastModel(now: { clock.date })
        model.accept(expired, scope: nil)
        let gate = WriteGate()
        let old = Task {
            await model.refreshExpired(isCurrent: { false }, refresh: {
                await gate.pass()
                return false
            })
        }
        try await eventuallyAsync { await gate.arrivals == 1 }
        model.reset(supported: true)
        model.accept(EvPlanFixtures.forecast(siteID: "other", vehicles: expired.vehicles), scope: nil)
        await model.refreshExpired(isCurrent: { true }, refresh: { true })
        await gate.open()
        await old.value
        #expect(model.handledExpiry != nil)
    }

    @Test("A saved forecast is observable for display but only a live answer can trigger a prompt")
    func observeLiveForecast() async {
        let model = EvForecastModel(now: { clock.date })
        model.reset(supported: true, saved: EvPlanSnapshot(forecast: expired, trips: [], savedAt: clock.date))
        #expect(model.state.forecast != nil)
        #expect(model.live == nil)
        await confirmation("Live forecast became available") { changed in
            _ = withObservationTracking { model.live } onChange: { changed() }
            model.accept(expired, scope: nil)
        }
        #expect(model.live == expired)
    }
}
