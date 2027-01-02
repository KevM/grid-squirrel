import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

extension EvCalendarCoordinatorAPIStub: MobileDashboardDataAPI {
    func fetchLivePower(siteID: String) async throws -> MobileLivePowerResponse {
        try await demo.fetchLivePower(siteID: siteID)
    }

    func refreshToday(siteID: String, request: SiteTodayRefreshRequest) async throws -> SiteTodayRefreshResponse {
        try await demo.refreshToday(siteID: siteID, request: request)
    }

    func fetchBill(siteID: String) async throws -> MobileBillResponse {
        try await demo.fetchBill(siteID: siteID)
    }
}

@MainActor
@Suite("EV calendar coordinator integration")
struct EvCalendarCoordinatorTests {
    @Test("Adding a calendar reads saved trips without retrying the server sync")
    func addReadsSavedTrips() async {
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast(siteID: "site-a"))
        let coordinator = DashboardCoordinator(siteID: "site-a", api: api, timerInterval: nil)
        coordinator.evCalendar.reminders.scheduler = nil
        let model = EvCalendarSettingsView(coordinator: coordinator, siteID: "site-a")
            .makeModel(generation: coordinator.siteGeneration)
        let error = await model.add(url: "https://example.org/calendar.ics", fields: .init())
        #expect(error == nil)
        #expect(api.staleSyncRequests == [false])
        #expect(api.forcedSyncCount == 0)
        #expect(api.tripsFetchCount == 1)
        #expect(coordinator.evCalendar.tripsAreKnown)

        await coordinator.evCalendar.refreshForecast(bypassCooldown: true)
        #expect(api.staleSyncRequests == [false, true])
        await model.syncNow()
        #expect(api.forcedSyncCount == 1)
    }

    @Test("Loads EV calendar forecast on Smart Shift appearance and confirms detected charges")
    func loadsForecastAndConfirmsCharge() async throws {
        let prompt = EvDetectedChargePrompt(
            vehicleJobId: "car-1",
            vehicleName: "Model Y",
            addedWallKwh: 16.5,
            estimatedSocPct: 70,
            chargeEndedAt: "2026-12-07T08:00:00Z",
            candidates: [EvDetectedChargeCandidate(vehicleJobId: "car-1", vehicleName: "Model Y", estimatedSocPct: 70)]
        )
        let forecast = EvCalendarForecast(
            siteId: "site-1",
            timeZone: "UTC",
            currencyCode: "USD",
            hasCalendars: true,
            subscriptions: [],
            detectedCharge: prompt,
            vehicles: [],
            billSummary: EvCalendarBillSummary(
                hasPlannedCharges: true,
                totalPlannedWallKwh: 24,
                totalEstimatedCost: 2.1,
                totalExportCushionKwh: 4,
                totalGridKwh: 20,
                currencyCode: "USD"
            ),
            generatedAt: "2026-12-07T12:00:00Z"
        )
        let api = EvCalendarCoordinatorAPIStub(forecast: forecast)
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil)
        coordinator.evCalendar.reminders.scheduler = nil

        await coordinator.loadTimingDetailAppeared()
        #expect(api.fetchCount == 1)
        #expect(coordinator.evCalendar.displayedForecast?.detectedCharge?.addedWallKwh == 16.5)

        await coordinator.evCalendar.confirmCharge(
            vehicleJobID: "car-1",
            socPct: 70,
            chargeEndedAt: "2026-12-07T08:00:00Z"
        )
        #expect(api.confirmCalls.count == 1)
        #expect(coordinator.evCalendar.displayedForecast?.detectedCharge == nil)

        // Switching site resets the previous site's forecast.
        coordinator.selectSite("site-2")
        #expect(coordinator.evCalendar.displayedForecast == nil)
    }
}
