import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

/// The "plan may be out of date" flag, kept apart so the main suite stays within the length limits.
extension EvPlanCoordinatorTests {
    @Test("The out-of-date flag clears on sign-out and on a home switch")
    func refreshFailureFlagClears() async throws {
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())
        api.failure = PWUsageAPIError.invalidResponse

        let signedOut = makeCoordinator(api, store: EvPlanFixtures.makeStore())
        await signedOut.evCalendar.refreshForecast()
        #expect(signedOut.evCalendar.forecast.refreshFailed)
        signedOut.authenticationInvalidated()
        #expect(!signedOut.evCalendar.forecast.refreshFailed)

        let switched = makeCoordinator(api, store: EvPlanFixtures.makeStore())
        await switched.evCalendar.refreshForecast()
        #expect(switched.evCalendar.forecast.refreshFailed)
        switched.selectSite("site-2")
        #expect(!switched.evCalendar.forecast.refreshFailed)
    }

    @Test("A failed charge confirm or dismiss does not mark the plan out of date")
    func chargeFailuresLeaveTheFlagAlone() async throws {
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast(withDetectedCharge: true))
        let coordinator = makeCoordinator(api, store: EvPlanFixtures.makeStore())
        await coordinator.evCalendar.refreshForecast()
        api.failure = PWUsageAPIError.invalidResponse
        let confirmed = await coordinator.evCalendar.confirmCharge(
            vehicleJobID: "car-1", socPct: 70, chargeEndedAt: "2026-12-10T01:00:00Z"
        )
        #expect(confirmed == false)
        #expect(coordinator.evCalendar.forecast.errorMessage != nil)
        #expect(!coordinator.evCalendar.forecast.refreshFailed)
        await coordinator.evCalendar.dismissCharge(chargeEndedAt: "2026-12-10T01:00:00Z")
        #expect(!coordinator.evCalendar.forecast.refreshFailed)
        #expect(api.dismissCalls == 1)
    }
}
