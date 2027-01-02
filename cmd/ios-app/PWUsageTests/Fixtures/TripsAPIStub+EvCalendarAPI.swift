@testable import PWUsage
import PWUsageCore

extension TripsAPIStub: EvCalendarAPI {
    func fetchEvCalendarForecast(siteID _: String, syncIfStale _: Bool) async throws -> EvCalendarForecast {
        fatalError("unused")
    }

    func syncEvCalendar(siteID _: String, force _: Bool) async throws -> EvCalendarForecast { fatalError("unused") }
    func fetchEvTransientMapStops(siteID _: String, date _: String?) async throws -> EvTransientMapStopsResponse {
        fatalError("unused")
    }

    func removeEvIgnoredLocation(siteID _: String, ignoredID _: Int) async throws -> EvTripMutationResponse {
        fatalError("unused")
    }

    func fetchEvCalendarSubscriptions(siteID _: String) async throws -> EvCalendarSubscriptionsResponse {
        fatalError("unused")
    }

    func createEvCalendarSubscription(
        siteID _: String, url _: String, label _: String, taggedOnly _: Bool, maxRoundTripMiles _: Double
    ) async throws -> EvSubscriptionMutationResponse { fatalError("unused") }
    func updateEvCalendarSubscription(
        siteID _: String, subscriptionID _: String, fields _: EvCalendarFields
    ) async throws -> EvSubscriptionMutationResponse { fatalError("unused") }
    func deleteEvCalendarSubscription(siteID _: String, subscriptionID _: String) async throws
        -> [EvCalendarSubscription] { fatalError("unused") }
    func confirmDetectedEvCharge(
        siteID _: String, vehicleJobID _: String, socPct _: Double, chargeEndedAt _: String
    ) async throws -> EvChargeConfirmation { fatalError("unused") }
    func dismissDetectedEvCharge(siteID _: String, chargeEndedAt _: String) async throws -> EvCalendarForecast {
        fatalError("unused")
    }
}
