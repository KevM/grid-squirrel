import Foundation
import Observation
import PWUsageCore

/// Coordinates one dashboard's calendars. A session change invalidates outstanding editor
/// callbacks even if the next verified session selects the same home.
@MainActor
@Observable
final class EvCalendarSession<Reminders: EvCalendarReminders> {
    let api: (any EvCalendarAPI)?
    let forecast: EvForecastModel
    let now: () -> Date
    private let accountScopeID: String?
    private let hasAccess: @MainActor () -> Bool
    private(set) var selectedSiteID: String
    private(set) var siteGeneration: Int

    var editsInFlight = 0
    var isUpdatingTrips: Bool { editsInFlight > 0 }
    var awaitingLocationForecast = false
    var locationRevision = 0
    var locationSyncRevision = 0
    @ObservationIgnored var locationSync: Task<Void, Never>?
    @ObservationIgnored private(set) var reloads = EvCalendarReloads()

    var canRequestAccountData: Bool { hasAccess() }
    var scope: SolarForecastSiteScope? {
        accountScopeID.map { SolarForecastSiteScope(accountScopeID: $0, siteID: selectedSiteID) }
    }

    var displayedForecast: EvCalendarForecast? { forecast.state.forecast }
    let reminders: Reminders
    var tripCache: EvTripCache { forecast.tripCache }
    var trips: [EvSavedTrip] { tripCache.trips }
    var tripsAreKnown: Bool { tripCache.knowsTrips(for: forecast.live) }
    var mapStops: EvMapStops? { tripCache.mapStops.stops }
    @ObservationIgnored var store: Reminders.Store

    init(
        siteID: String, accountScopeID: String?, generation: Int, api: (any EvCalendarAPI)?,
        store: Reminders.Store, reminders: Reminders,
        now: @escaping () -> Date, hasAccess: @escaping @MainActor () -> Bool
    ) {
        selectedSiteID = siteID
        self.accountScopeID = accountScopeID
        siteGeneration = generation
        self.api = api
        self.store = store
        self.reminders = reminders
        self.now = now
        self.hasAccess = hasAccess
        forecast = EvForecastModel(now: now)
    }

    func sessionChanged(siteID: String, generation: Int) {
        // Keep offline readings on a failed check, but never show one home's plan at another.
        if siteID == selectedSiteID {
            forecast.cancel()
            tripCache.suspend()
        } else {
            awaitingLocationForecast = false
            forecast.reset(supported: api != nil)
        }
        selectedSiteID = siteID
        siteGeneration = generation
        editsInFlight = 0
        locationSync?.cancel()
        locationSync = nil
        reloads = EvCalendarReloads()
    }

    func signOut() {
        awaitingLocationForecast = false
        restorePlan(loadSaved: false)
        reminders.signOut()
    }
}
