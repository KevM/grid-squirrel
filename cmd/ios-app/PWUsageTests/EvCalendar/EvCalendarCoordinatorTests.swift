import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
final class EvCalendarCoordinatorAPIStub: MobileDashboardDataAPI, EvCalendarAPI {
    struct ConfirmCall: Equatable {
        let siteID: String
        let vehicleJobID: String
        let socPct: Double
    }

    private let demo = DemoAPI()
    var forecast: EvCalendarForecast
    private(set) var confirmCalls: [ConfirmCall] = []
    private(set) var dismissCalls = 0
    private(set) var staleSyncRequests: [Bool] = []
    private(set) var fetchCount = 0
    private(set) var forcedSyncCount = 0
    private(set) var taggedOnlyAtSync: [Bool] = []
    var failure: (any Error)?
    var pendingDismissal: CheckedContinuation<Void, Never>?
    var holdDismissal = false
    var holdChargeCommit = false
    var pendingChargeCommit: CheckedContinuation<Void, Never>?
    var holdForecast = false
    private var pendingForecast: CheckedContinuation<Void, Never>?
    var trips: [EvTripForecast] = []
    private(set) var tripsFetchCount = 0
    var holdTrips = false
    var tripsFailure: (any Error)?
    private var pendingTrips: [CheckedContinuation<Void, Never>] = []
    var mapStops = EvTransientMapStopsResponse(home: nil, stops: [])
    private(set) var mapStopsFetchCount = 0
    var holdMapStops = false
    var mapStopsFailure: (any Error)?
    private var pendingMapStops: [CheckedContinuation<Void, Never>] = []
    var mapStopsArePending: Bool { !pendingMapStops.isEmpty }

    func releaseMapStops() {
        let all = pendingMapStops
        pendingMapStops = []
        all.forEach { $0.resume() }
    }

    var forecastIsPending: Bool { pendingForecast != nil }
    var tripsArePending: Bool { !pendingTrips.isEmpty }
    var pendingTripsCount: Int { pendingTrips.count }

    func releaseForecast() {
        pendingForecast?.resume()
        pendingForecast = nil
    }

    func releaseTrips() {
        let all = pendingTrips
        pendingTrips = []
        all.forEach { $0.resume() }
    }

    /// Releases one held trips request, so tests can land answers out of order.
    func releaseTrips(at index: Int) {
        pendingTrips.remove(at: index).resume()
    }

    private func answerForecast() async throws -> EvCalendarForecast {
        fetchCount += 1
        let answer = forecast
        if holdForecast { await withCheckedContinuation { pendingForecast = $0 } }
        if let failure { throw failure }
        return answer
    }

    init(forecast: EvCalendarForecast) {
        self.forecast = forecast
    }

    func fetchLivePower(siteID: String) async throws -> MobileLivePowerResponse {
        try await demo.fetchLivePower(siteID: siteID)
    }

    func refreshToday(siteID: String, request: SiteTodayRefreshRequest) async throws -> SiteTodayRefreshResponse {
        try await demo.refreshToday(siteID: siteID, request: request)
    }

    func fetchBill(siteID: String) async throws -> MobileBillResponse {
        try await demo.fetchBill(siteID: siteID)
    }

    func fetchEvCalendarForecast(siteID _: String, syncIfStale: Bool) async throws -> EvCalendarForecast {
        staleSyncRequests.append(syncIfStale)
        return try await answerForecast()
    }

    func syncEvCalendar(siteID _: String, force: Bool) async throws -> EvCalendarForecast {
        if force {
            forcedSyncCount += 1
            if let subscription = settings.subscriptions.first {
                taggedOnlyAtSync.append(subscription.taggedOnly)
            }
        }
        return try await answerForecast()
    }

    func fetchEvCalendarTrips(siteID _: String) async throws -> EvCalendarTripsResponse {
        tripsFetchCount += 1
        let answer = trips
        if holdTrips { await withCheckedContinuation { pendingTrips.append($0) } }
        if let tripsFailure { throw tripsFailure }
        return EvCalendarTripsResponse(trips: answer, ignoredLocations: [], home: nil)
    }

    func fetchEvTransientMapStops(siteID _: String, date _: String?) async throws -> EvTransientMapStopsResponse {
        mapStopsFetchCount += 1
        let answer = mapStops
        if holdMapStops { await withCheckedContinuation { pendingMapStops.append($0) } }
        if let mapStopsFailure { throw mapStopsFailure }
        return answer
    }

    func setEvTripExcluded(siteID _: String, tripID _: Int, excluded _: Bool) async throws -> EvTripMutationResponse {
        EvTripMutationResponse(trips: [], forecast: forecast)
    }

    func setEvTripChained(siteID _: String, tripID _: Int, chained _: Bool) async throws -> EvTripMutationResponse {
        EvTripMutationResponse(trips: [], forecast: forecast)
    }

    private(set) var ignoreTripCount = 0

    func ignoreEvTripLocation(
        siteID _: String,
        tripID _: Int,
        label _: String?
    ) async throws -> EvTripMutationResponse {
        ignoreTripCount += 1
        return EvTripMutationResponse(trips: trips, forecast: forecast)
    }

    var ignoredPlaceTrips: [EvTripForecast] = []

    func removeEvIgnoredLocation(siteID _: String, ignoredID _: Int) async throws -> EvTripMutationResponse {
        EvTripMutationResponse(trips: ignoredPlaceTrips, forecast: forecast)
    }

    private(set) var settingsFetchCount = 0
    let settings = EvCalendarSettingsAPIStub()

    func fetchEvCalendarSubscriptions(siteID: String) async throws -> EvCalendarSubscriptionsResponse {
        settingsFetchCount += 1
        return try await settings.fetchEvCalendarSubscriptions(siteID: siteID)
    }

    func createEvCalendarSubscription(
        siteID: String, url: String, label: String, taggedOnly: Bool, maxRoundTripMiles: Double
    ) async throws -> EvSubscriptionMutationResponse {
        try await settings.createEvCalendarSubscription(
            siteID: siteID, url: url, label: label, taggedOnly: taggedOnly, maxRoundTripMiles: maxRoundTripMiles)
    }

    func updateEvCalendarSubscription(
        siteID: String, subscriptionID: String, fields: EvCalendarFields
    ) async throws -> EvSubscriptionMutationResponse {
        try await settings.updateEvCalendarSubscription(
            siteID: siteID, subscriptionID: subscriptionID, fields: fields)
    }

    func deleteEvCalendarSubscription(
        siteID: String,
        subscriptionID: String
    ) async throws -> [EvCalendarSubscription] {
        try await settings.deleteEvCalendarSubscription(siteID: siteID, subscriptionID: subscriptionID)
    }

    func confirmDetectedEvCharge(
        siteID: String,
        vehicleJobID: String,
        socPct: Double,
        chargeEndedAt _: String
    ) async throws -> EvChargeConfirmation {
        confirmCalls.append(ConfirmCall(siteID: siteID, vehicleJobID: vehicleJobID, socPct: socPct))
        if holdChargeCommit { await withCheckedContinuation { pendingChargeCommit = $0 } }
        if let failure { throw failure }
        let updated = EvCalendarForecast(
            siteId: forecast.siteId,
            timeZone: forecast.timeZone,
            currencyCode: forecast.currencyCode,
            hasCalendars: forecast.hasCalendars,
            subscriptions: forecast.subscriptions,
            detectedCharge: nil,
            vehicles: forecast.vehicles,
            billSummary: forecast.billSummary,
            generatedAt: forecast.generatedAt
        )
        return EvChargeConfirmation(forecast: updated, jobs: [])
    }

    func dismissDetectedEvCharge(siteID _: String, chargeEndedAt _: String) async throws -> EvCalendarForecast {
        dismissCalls += 1
        if holdChargeCommit { await withCheckedContinuation { pendingChargeCommit = $0 } }
        let forecast = self.forecast
        if holdDismissal { await withCheckedContinuation { pendingDismissal = $0 } }
        if let failure { throw failure }
        return forecast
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
