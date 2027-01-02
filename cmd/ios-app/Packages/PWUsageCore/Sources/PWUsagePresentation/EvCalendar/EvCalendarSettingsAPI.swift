import PWUsageCore

/// What Settings › EV Calendars needs: the linked calendars and the ignored places.
@MainActor
protocol EvCalendarSettingsAPI: AnyObject {
    func removeEvIgnoredLocation(siteID: String, ignoredID: Int) async throws -> EvTripMutationResponse
    func fetchEvCalendarSubscriptions(siteID: String) async throws -> EvCalendarSubscriptionsResponse
    func createEvCalendarSubscription(
        siteID: String,
        url: String,
        label: String,
        taggedOnly: Bool,
        maxRoundTripMiles: Double
    ) async throws -> EvSubscriptionMutationResponse
    func updateEvCalendarSubscription(
        siteID: String, subscriptionID: String, fields: EvCalendarFields
    ) async throws -> EvSubscriptionMutationResponse
    func deleteEvCalendarSubscription(siteID: String, subscriptionID: String) async throws -> [EvCalendarSubscription]
}

@MainActor
protocol EvCalendarListForecast: AnyObject {
    var syncedSubscriptions: [EvCalendarSubscription] { get }
    func loadForecast(covering subscriptions: [EvCalendarSubscription]) async
}
