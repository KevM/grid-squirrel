import Foundation
import PWUsageCore
import Testing
#if SWIFT_PACKAGE
    @testable import PWUsagePresentation
#else
    @testable import PWUsage
#endif

@MainActor
final class EvCalendarCoordinatorAPIStub: EvCalendarAPI {
    struct ConfirmCall: Equatable {
        let siteID: String
        let vehicleJobID: String
        let socPct: Double
    }

    #if !SWIFT_PACKAGE
        let demo = DemoAPI()
    #endif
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
