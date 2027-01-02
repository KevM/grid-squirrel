import Foundation
import PWUsageCore

@MainActor
protocol EvCalendarAPI: EvForecastReading, EvCalendarSettingsAPI, EvTripEditing, EvMapStopReading {
    func confirmDetectedEvCharge(
        siteID: String,
        vehicleJobID: String,
        socPct: Double,
        chargeEndedAt: String
    ) async throws -> EvChargeConfirmation
    func dismissDetectedEvCharge(siteID: String, chargeEndedAt: String) async throws -> EvCalendarForecast
}

protocol EvCalendarPlanStorage {
    func snapshot(for scope: SolarForecastSiteScope) -> EvPlanSnapshot?
    func needsLocationForecast(for scope: SolarForecastSiteScope) -> Bool
    func markLocationPending(for scope: SolarForecastSiteScope) throws
    func save(_ snapshot: EvPlanSnapshot, for scope: SolarForecastSiteScope) throws
}

@MainActor
protocol EvCalendarReminders: AnyObject {
    associatedtype Store: EvCalendarPlanStorage
    func enable() async
    func sync(siteID: String, state: EvForecastState, scope: SolarForecastSiteScope?, store: Store, now: Date) async
    @discardableResult func clearPending(for siteID: String) -> Task<Void, Never>?
    func signOut()
}
