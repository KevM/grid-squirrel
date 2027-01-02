import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
@Suite("Saved charging plan in the coordinator")
struct EvPlanCoordinatorTests {
    let scope = EvPlanFixtures.scope
    var launch: Date { EvPlanFixtures.date("2026-12-10T02:00:00Z") }

    func makeCoordinator(
        _ api: any MobileDashboardDataAPI, store: EvPlanStore, account: String? = "account"
    ) -> DashboardCoordinator {
        let result = DashboardCoordinator(
            siteID: "site-1", api: api, accountScopeID: account, now: { launch }, timerInterval: nil
        )
        result.evCalendar.reminders.scheduler = nil
        result.evCalendar.store = store
        result.evCalendar.restorePlan()
        return result
    }

    private func savedSnapshot(
        _ forecast: EvCalendarForecast = EvPlanFixtures.forecast(), trips: [EvTripForecast] = []
    ) -> EvPlanSnapshot {
        EvPlanSnapshot(forecast: forecast, trips: trips.map(EvSavedTrip.init), savedAt: launch)
    }

    @Test("A coordinator built with an EV calendar API starts waiting, never unsupported")
    func calendarAPIIsKnownBeforeTheFirstRender() {
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())
        let coordinator = DashboardCoordinator(
            siteID: "site-1", api: api, accountScopeID: "account", now: { launch }, timerInterval: nil)
        guard case .waiting = coordinator.evCalendar.forecast.state else {
            Issue.record("expected .waiting, got \(coordinator.evCalendar.forecast.state)")
            return
        }
    }

    @Test("A saved plan belongs to one account and home")
    func savedPlanIsScoped() throws {
        let store = EvPlanFixtures.makeStore()
        try store.save(savedSnapshot(), for: scope)
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())
        #expect(makeCoordinator(api, store: store, account: "other").evCalendar.forecast.state == .waiting(saved: nil))
        #expect(makeCoordinator(api, store: store, account: nil).evCalendar.forecast.state == .waiting(saved: nil))
        let coordinator = makeCoordinator(api, store: store)
        coordinator.selectSite("site-2")
        #expect(coordinator.evCalendar.forecast.state == .waiting(saved: nil))
        #expect(coordinator.evCalendar.trips.isEmpty)
        coordinator.selectSite("site-1")
        #expect(coordinator.evCalendar.forecast.state == .waiting(saved: savedSnapshot()))
    }

    @Test("Only a loaded forecast feeds notifications and the charge prompt")
    func notificationsNeedALoadedForecast() async throws {
        let store = EvPlanFixtures.makeStore()
        try store.save(savedSnapshot(), for: scope)
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())
        let coordinator = makeCoordinator(api, store: store)
        #expect(coordinator.evCalendar.forecast.live == nil)
        #expect(coordinator.evCalendar.displayedForecast != nil)
        api.failure = PWUsageAPIError.invalidResponse
        await coordinator.evCalendar.refreshForecast()
        #expect(coordinator.evCalendar.forecast.live == nil)
    }

    @Test("A forecast that lands after sign-out is neither published nor saved")
    func lateForecastAfterSignOut() async throws {
        let store = EvPlanFixtures.makeStore()
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())
        api.holdForecast = true
        let coordinator = makeCoordinator(api, store: store)
        let refresh = Task { await coordinator.evCalendar.refreshForecast() }
        try await eventually { api.forecastIsPending }
        coordinator.authenticationInvalidated()
        api.releaseForecast()
        _ = await refresh.value
        #expect(coordinator.evCalendar.forecast.state == .waiting(saved: nil))
        #expect(coordinator.evCalendar.displayedForecast == nil)
        #expect(store.snapshot(for: scope) == nil)
    }

    @Test("A forecast that lands after a home switch is neither published nor saved")
    func lateForecastAfterHomeSwitch() async throws {
        let store = EvPlanFixtures.makeStore()
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())
        api.holdForecast = true
        let coordinator = makeCoordinator(api, store: store)
        let refresh = Task { await coordinator.evCalendar.refreshForecast() }
        try await eventually { api.forecastIsPending }
        coordinator.selectSite("site-2")
        api.releaseForecast()
        _ = await refresh.value
        #expect(coordinator.evCalendar.forecast.state == .waiting(saved: nil))
        #expect(store.snapshot(for: scope) == nil)
        #expect(store.snapshot(for: SolarForecastSiteScope(accountScopeID: "account", siteID: "site-2")) == nil)
    }

    @Test("A failure that lands after a home switch does not replace the new home's state")
    func lateFailureAfterHomeSwitch() async throws {
        let store = EvPlanFixtures.makeStore()
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())
        api.holdForecast = true
        api.failure = PWUsageAPIError.invalidResponse
        let coordinator = makeCoordinator(api, store: store)
        let refresh = Task { await coordinator.evCalendar.refreshForecast() }
        try await eventually { api.forecastIsPending }
        coordinator.selectSite("site-2")
        api.releaseForecast()
        _ = await refresh.value
        #expect(coordinator.evCalendar.forecast.state == .waiting(saved: nil))
        #expect(coordinator.evCalendar.forecast.errorMessage == nil)
    }

    @Test("Trips that land after sign-out or a home switch are neither published nor saved")
    func lateTripsAreDropped() async throws {
        for signOut in [true, false] {
            let store = EvPlanFixtures.makeStore()
            let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())
            api.trips = [EvPlanFixtures.trip("a")]
            let coordinator = makeCoordinator(api, store: store)
            await coordinator.evCalendar.refreshForecast()
            let before = try #require(store.snapshot(for: scope))
            api.holdTrips = true
            let refresh = Task { await coordinator.evCalendar.refreshTripsIfNeeded(force: false) }
            try await eventually { api.tripsArePending }
            if signOut { coordinator.authenticationInvalidated() } else { coordinator.selectSite("site-2") }
            api.releaseTrips()
            await refresh.value
            #expect(coordinator.evCalendar.trips.isEmpty)
            #expect(store.snapshot(for: scope) == before)
        }
    }

    @Test("An API that is not an EvCalendarAPI is unsupported and writes nothing")
    func unsupportedWritesNothing() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let coordinator = DashboardCoordinator(
            siteID: "site-1", api: NoCalendarAPI(), accountScopeID: "account", timerInterval: nil
        )
        coordinator.evCalendar.store = EvPlanStore(directory: directory)
        coordinator.evCalendar.restorePlan()
        #expect(coordinator.evCalendar.forecast.state == .unsupported)
        await coordinator.evCalendar.refreshForecast()
        await coordinator.evCalendar.refreshTripsIfNeeded(force: true)
        #expect(coordinator.evCalendar.forecast.state == .unsupported)
        #expect(!FileManager.default.fileExists(atPath: directory.path))
    }

    @Test("A forecast applied after sign-out is not published or saved")
    func applyAfterSignOutIsDropped() async throws {
        let store = EvPlanFixtures.makeStore()
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())
        let coordinator = makeCoordinator(api, store: store)
        coordinator.authenticationInvalidated()
        await coordinator.evCalendar.applyForecast(EvPlanFixtures.forecast())
        #expect(coordinator.evCalendar.forecast.state == .waiting(saved: nil))
        #expect(store.snapshot(for: scope) == nil)
    }

    @Test("A forecast for another home applied after a home switch is not published or saved")
    func applyForOtherHomeIsDropped() async throws {
        let store = EvPlanFixtures.makeStore()
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())
        let coordinator = makeCoordinator(api, store: store)
        coordinator.selectSite("site-2")
        await coordinator.evCalendar.applyForecast(EvPlanFixtures.forecast(siteID: "site-1"))
        #expect(coordinator.evCalendar.forecast.state == .waiting(saved: nil))
        #expect(store.snapshot(for: scope) == nil)
        #expect(store.snapshot(for: SolarForecastSiteScope(accountScopeID: "account", siteID: "site-2")) == nil)
    }

    @Test("A forecast from before sign-out and sign-in again is dropped when its generation is known")
    func applyFromEarlierGenerationIsDropped() async throws {
        let store = EvPlanFixtures.makeStore()
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())
        let coordinator = makeCoordinator(api, store: store)
        let earlier = coordinator.siteGeneration
        coordinator.authenticationInvalidated()
        coordinator.authenticationRestored()
        await coordinator.evCalendar.applyForecast(EvPlanFixtures.forecast(), generation: earlier)
        #expect(coordinator.evCalendar.forecast.state == .waiting(saved: nil))
        #expect(store.snapshot(for: scope) == nil)
    }

    @Test("Confirming a charge after sign-out publishes and saves nothing")
    func confirmAfterSignOutIsDropped() async throws {
        let store = EvPlanFixtures.makeStore()
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())
        let coordinator = makeCoordinator(api, store: store)
        coordinator.authenticationInvalidated()
        let confirmed = await coordinator.evCalendar.confirmCharge(
            vehicleJobID: "car-1", socPct: 70, chargeEndedAt: "2026-12-10T01:00:00Z"
        )
        #expect(confirmed == false)
        #expect(coordinator.evCalendar.forecast.state == .waiting(saved: nil))
        #expect(store.snapshot(for: scope) == nil)
    }
}
