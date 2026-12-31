import Foundation
import PWUsageCore

/// The demo's calendar lives in memory like its Jobs, so changes to trips reset with the session.
extension DemoAPI: EvCalendarAPI {
    static let linkRefused = "The demo can't link calendars. Sign in to add yours."

    private var cars: [LoadProfile] { demoJobs.map(\.profile).filter { $0.kind == .car } }

    private var evForecast: EvCalendarForecast {
        let source = currentSource()
        return demoCalendar.forecast(cars: cars, source: source, now: now())
    }

    private var evMutation: EvTripMutationResponse {
        EvTripMutationResponse(
            trips: demoCalendar.trips(cars: cars, now: now()), forecast: evForecast,
            ignoredLocations: demoCalendar.ignored)
    }

    func fetchEvCalendarForecast(siteID _: String, syncIfStale _: Bool) async throws -> EvCalendarForecast {
        evForecast
    }

    func syncEvCalendar(siteID _: String, force _: Bool) async throws -> EvCalendarForecast { evForecast }

    func fetchEvCalendarTrips(siteID _: String) async throws -> EvCalendarTripsResponse {
        EvCalendarTripsResponse(
            trips: demoCalendar.trips(cars: cars, now: now()), ignoredLocations: demoCalendar.ignored,
            home: DemoCalendar.home)
    }

    func fetchEvTransientMapStops(siteID _: String, date: String?) async throws -> EvTransientMapStopsResponse {
        let stops = demoCalendar.stops(cars: cars, now: now())
        return EvTransientMapStopsResponse(
            home: DemoCalendar.home, stops: stops.filter { date == nil || $0.date == date })
    }

    func setEvTripExcluded(siteID _: String, tripID: Int, excluded: Bool) async throws -> EvTripMutationResponse {
        demoCalendar.setExcluded(excluded, tripID: tripID)
        return evMutation
    }

    func setEvTripChained(siteID _: String, tripID: Int, chained: Bool) async throws -> EvTripMutationResponse {
        demoCalendar.setCombined(chained, tripID: tripID)
        return evMutation
    }

    func ignoreEvTripLocation(siteID _: String, tripID: Int, label _: String?) async throws -> EvTripMutationResponse {
        demoCalendar.ignorePlace(ofTrip: tripID)
        return evMutation
    }

    func removeEvIgnoredLocation(siteID _: String, ignoredID: Int) async throws -> EvTripMutationResponse {
        demoCalendar.restorePlace(id: ignoredID)
        return evMutation
    }

    func fetchEvCalendarSubscriptions(siteID _: String) async throws -> EvCalendarSubscriptionsResponse {
        EvCalendarSubscriptionsResponse(
            subscriptions: demoCalendar.subscriptions, ignoredLocations: demoCalendar.ignored)
    }

    /// A link is the person's own calendar, so it is refused rather than held or pretended to work.
    func createEvCalendarSubscription(
        siteID _: String, url _: String, label _: String, taggedOnly _: Bool, maxRoundTripMiles _: Double
    ) async throws -> EvSubscriptionMutationResponse {
        throw PWUsageAPIError.requestRejected(statusCode: 403, message: Self.linkRefused)
    }

    func updateEvCalendarSubscription(
        siteID _: String, subscriptionID: String, fields: EvCalendarFields
    ) async throws -> EvSubscriptionMutationResponse {
        demoCalendar.updateSubscription(
            id: subscriptionID, fields: fields)
        guard let updated = demoCalendar.subscriptions.first(where: { $0.id == subscriptionID }) else {
            throw PWUsageAPIError.requestRejected(statusCode: 404, message: nil)
        }
        return EvSubscriptionMutationResponse(subscription: updated, subscriptions: demoCalendar.subscriptions)
    }

    func deleteEvCalendarSubscription(
        siteID _: String, subscriptionID: String
    ) async throws -> [EvCalendarSubscription] {
        demoCalendar.removeSubscription(id: subscriptionID)
        return demoCalendar.subscriptions
    }

    /// The demo detects no charges, so there is never one to confirm or dismiss.
    func confirmDetectedEvCharge(
        siteID _: String, vehicleJobID _: String, socPct _: Double, chargeEndedAt _: String
    ) async throws -> EvChargeConfirmation {
        EvChargeConfirmation(forecast: evForecast, jobs: demoJobs)
    }

    func dismissDetectedEvCharge(siteID _: String, chargeEndedAt _: String) async throws -> EvCalendarForecast {
        evForecast
    }
}

extension DemoAPI: EvTimelineAPI {
    func fetchTimeline(siteID: String, jobID: String) async throws -> EvTimeline {
        guard siteID == DemoFixtures.site.id, let plan = evForecast.vehicles.first(where: { $0.id == jobID }),
              let settings = cars.first(where: { $0.id == jobID })?.carSettings else {
            throw URLError(.badServerResponse)
        }
        let date = now()
        return .demo(plan: plan, trips: demoCalendar.trips(cars: cars, now: date),
                     efficiency: settings.chargingEfficiency ?? CarLoadSettings.defaultChargingEfficiency,
                     zone: DemoFixtures.timeZone, now: date)
    }
}
