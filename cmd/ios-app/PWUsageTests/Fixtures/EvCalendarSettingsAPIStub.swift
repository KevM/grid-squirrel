import Foundation
@testable import PWUsage
import PWUsageCore

/// Records what EV Calendars settings asks of the API and answers from in-memory lists.
@MainActor
final class EvCalendarSettingsAPIStub: EvCalendarSettingsAPI {
    struct Fields: Equatable {
        let label: String
        let taggedOnly: Bool
        let maxRoundTripMiles: Double
    }

    enum Call: Equatable {
        case fetch
        case create(url: String, Fields)
        case update(id: String, Fields)
        case delete(id: String)
        case addPlace(String)
        case removePlace(Int)
    }

    var subscriptions: [EvCalendarSubscription] = []
    var ignored: [EvIgnoredLocation] = []
    var forecastOnPlaceChange: EvCalendarForecast?
    var failure: (any Error)?
    /// Holds the next update inside the call until `releaseHeldUpdate()`, like a slow network.
    var holdsNextUpdate = false
    var shared: SharedHomeSummary?
    var holdPlace = false
    var heldPlace: CheckedContinuation<Void, Never>?
    var holdFetch = false
    private(set) var heldFetch: CheckedContinuation<Void, Never>?

    func releaseFetch() {
        heldFetch?.resume()
        heldFetch = nil
    }

    private(set) var heldUpdate: CheckedContinuation<Void, Never>?
    private(set) var calls: [Call] = []

    func releaseHeldUpdate() {
        heldUpdate?.resume()
        heldUpdate = nil
    }

    static func subscription(
        id: String = "sub-1", label: String = "Personal", taggedOnly: Bool = false, miles: Double = 400
    ) -> EvCalendarSubscription {
        EvCalendarSubscription(
            id: id, siteId: "site-1", label: label, urlHost: "p1-caldav.icloud.com",
            taggedOnly: taggedOnly, maxRoundTripMiles: miles, lastStatus: "ok"
        )
    }

    private func record(_ call: Call) throws {
        calls.append(call)
        if let failure { throw failure }
    }

    func fetchEvCalendarSubscriptions(siteID _: String) async throws -> EvCalendarSubscriptionsResponse {
        try record(.fetch)
        let snapshot = EvCalendarSubscriptionsResponse(
            subscriptions: subscriptions, ignoredLocations: ignored, shared: shared)
        if holdFetch { await withCheckedContinuation { heldFetch = $0 } }
        return snapshot
    }

    func createEvCalendarSubscription(
        siteID _: String, url: String, label: String, taggedOnly: Bool, maxRoundTripMiles: Double
    ) async throws -> EvSubscriptionMutationResponse {
        let fields = Fields(label: label, taggedOnly: taggedOnly, maxRoundTripMiles: maxRoundTripMiles)
        try record(.create(url: url, fields))
        let created = Self.subscription(
            id: "sub-\(subscriptions.count + 1)", label: label, taggedOnly: taggedOnly, miles: maxRoundTripMiles)
        subscriptions.append(created)
        return EvSubscriptionMutationResponse(subscription: created, subscriptions: subscriptions)
    }

    func updateEvCalendarSubscription(
        siteID _: String, subscriptionID: String, label: String, taggedOnly: Bool, maxRoundTripMiles: Double
    ) async throws -> EvSubscriptionMutationResponse {
        try record(.update(
            id: subscriptionID, Fields(label: label, taggedOnly: taggedOnly, maxRoundTripMiles: maxRoundTripMiles)))
        if holdsNextUpdate {
            holdsNextUpdate = false
            await withCheckedContinuation { heldUpdate = $0 }
        }
        let updated = Self.subscription(
            id: subscriptionID, label: label, taggedOnly: taggedOnly, miles: maxRoundTripMiles)
        subscriptions = subscriptions.map { $0.id == subscriptionID ? updated : $0 }
        return EvSubscriptionMutationResponse(subscription: updated, subscriptions: subscriptions)
    }

    func deleteEvCalendarSubscription(
        siteID _: String, subscriptionID: String
    ) async throws -> [EvCalendarSubscription] {
        try record(.delete(id: subscriptionID))
        subscriptions.removeAll { $0.id == subscriptionID }
        return subscriptions
    }

    func addEvIgnoredLocation(
        siteID _: String, location: String, label _: String?
    ) async throws -> EvTripMutationResponse {
        try record(.addPlace(location))
        ignored.append(EvIgnoredLocation(id: ignored.count + 1, label: location, createdAt: "2026-12-12T00:00:00Z"))
        let response = EvTripMutationResponse(trips: [], forecast: forecastOnPlaceChange, ignoredLocations: ignored)
        if holdPlace { await withCheckedContinuation { heldPlace = $0 } }
        return response
    }

    func removeEvIgnoredLocation(siteID _: String, ignoredID: Int) async throws -> EvTripMutationResponse {
        try record(.removePlace(ignoredID))
        ignored.removeAll { $0.id == ignoredID }
        return EvTripMutationResponse(trips: [], forecast: forecastOnPlaceChange, ignoredLocations: ignored)
    }
}
