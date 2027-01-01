#if canImport(FoundationEssentials)
    import FoundationEssentials
#else
    import Foundation
#endif

public struct EvCalendarSubscription: Codable, Equatable, Identifiable, Sendable {
    public let id: String
    public let siteId: String
    public let label: String
    public let color: String?
    public let matchedTags: [String]?
    /// Masked host only; the decrypted `.ics` URL is never returned.
    public let urlHost: String
    public let taggedOnly: Bool
    public let maxRoundTripMiles: Double
    public let lastFetchedAt: String?
    public let lastParsedAt: String?
    public let lastStatus: String?

    public init(
        id: String, siteId: String, label: String, urlHost: String, taggedOnly: Bool, maxRoundTripMiles: Double,
        lastFetchedAt: String? = nil, lastParsedAt: String? = nil, lastStatus: String? = nil,
        color: String? = nil, matchedTags: [String]? = nil
    ) {
        self.id = id
        self.siteId = siteId
        self.label = label
        self.color = color
        self.matchedTags = matchedTags
        self.urlHost = urlHost
        self.taggedOnly = taggedOnly
        self.maxRoundTripMiles = maxRoundTripMiles
        self.lastFetchedAt = lastFetchedAt
        self.lastParsedAt = lastParsedAt
        self.lastStatus = lastStatus
    }

    /// This calendar with `other`'s sync result when that one is newer. Its settings stay as they are.
    public func withSyncResult(ifNewerIn other: EvCalendarSubscription) -> EvCalendarSubscription {
        guard other.id == id, let theirs = other.lastFetchedAt.flatMap(EvChargeNotificationPlanner.parseISO),
              lastFetchedAt.flatMap(EvChargeNotificationPlanner.parseISO).map({ theirs > $0 }) ?? true
        else { return self }
        return EvCalendarSubscription(
            id: id, siteId: siteId, label: label, urlHost: urlHost, taggedOnly: taggedOnly,
            maxRoundTripMiles: maxRoundTripMiles, lastFetchedAt: other.lastFetchedAt,
            lastParsedAt: other.lastParsedAt, lastStatus: other.lastStatus,
            color: color, matchedTags: other.matchedTags
        )
    }
}

public struct EvIgnoredLocation: Codable, Equatable, Identifiable, Sendable {
    public let id: Int
    public let label: String
    public let createdAt: String

    public init(id: Int, label: String, createdAt: String) {
        self.id = id
        self.label = label
        self.createdAt = createdAt
    }
}

public struct EvCalendarSubscriptionsResponse: Codable, Equatable, Sendable {
    public let subscriptions: [EvCalendarSubscription]
    public let ignoredLocations: [EvIgnoredLocation]

    public let shared: SharedHomeSummary?

    public init(
        subscriptions: [EvCalendarSubscription], ignoredLocations: [EvIgnoredLocation], shared: SharedHomeSummary? = nil
    ) {
        self.shared = shared
        self.subscriptions = subscriptions
        self.ignoredLocations = ignoredLocations
    }
}

public struct EvTripForecast: Codable, Equatable, Identifiable, Sendable {
    public let id: Int
    public let subscriptionId: String
    public let vehicleJobId: String
    public let eventUidHash: String
    public let date: String
    public let startAt: String
    public let endAt: String
    public let displayTitle: String
    public let distanceMiles: Double?
    public let estimatedWallKwh: Double?
    public let chainedFromPrevious: Bool
    public let excluded: Bool
    public let skipReason: String?

    public init(
        id: Int, subscriptionId: String, vehicleJobId: String, eventUidHash: String,
        date: String, startAt: String, endAt: String, displayTitle: String,
        distanceMiles: Double?, estimatedWallKwh: Double?,
        chainedFromPrevious: Bool, excluded: Bool, skipReason: String? = nil
    ) {
        self.id = id
        self.subscriptionId = subscriptionId
        self.vehicleJobId = vehicleJobId
        self.eventUidHash = eventUidHash
        self.date = date
        self.startAt = startAt
        self.endAt = endAt
        self.displayTitle = displayTitle
        self.distanceMiles = distanceMiles
        self.estimatedWallKwh = estimatedWallKwh
        self.chainedFromPrevious = chainedFromPrevious
        self.excluded = excluded
        self.skipReason = skipReason
    }
}

public struct EvLatLng: Codable, Equatable, Sendable {
    public let latitude: Double
    public let longitude: Double

    public init(latitude: Double, longitude: Double) {
        self.latitude = latitude
        self.longitude = longitude
    }
}

public struct EvTransientMapStop: Codable, Equatable, Identifiable, Sendable {
    public let eventUidHash: String
    public let vehicleJobId: String
    public let date: String
    public let title: String
    public let latitude: Double
    public let longitude: Double
    public let applePlaceId: String?
    public let applePlaceName: String?
    /// Rounded calendar or Census area coordinates. Map coordinates above are never forecast inputs.
    public let weatherLocation: EvLatLng?

    public var id: String { EvTripForecast.stableKey(eventUidHash: eventUidHash, vehicleJobId: vehicleJobId) }

    public init(
        eventUidHash: String, vehicleJobId: String, date: String,
        title: String, latitude: Double, longitude: Double, applePlaceId: String? = nil,
        applePlaceName: String? = nil, weatherLocation: EvLatLng? = nil
    ) {
        self.eventUidHash = eventUidHash
        self.vehicleJobId = vehicleJobId
        self.date = date
        self.title = title
        self.latitude = latitude
        self.longitude = longitude
        self.applePlaceId = applePlaceId
        self.applePlaceName = applePlaceName
        self.weatherLocation = weatherLocation
    }
}

public struct EvCalendarTripsResponse: Codable, Equatable, Sendable {
    public let trips: [EvTripForecast]
    public let ignoredLocations: [EvIgnoredLocation]
    public let home: EvLatLng?

    public init(trips: [EvTripForecast], ignoredLocations: [EvIgnoredLocation], home: EvLatLng?) {
        self.trips = trips
        self.ignoredLocations = ignoredLocations
        self.home = home
    }
}

public struct EvTransientMapStopsResponse: Codable, Equatable, Sendable {
    public let home: EvLatLng?
    public let stops: [EvTransientMapStop]

    public init(home: EvLatLng?, stops: [EvTransientMapStop]) {
        self.home = home
        self.stops = stops
    }
}

public struct EvVehicleCurrentSoc: Codable, Equatable, Sendable {
    public let socPct: Double
    public let source: String
    public let confidence: String
    public let recordedAt: String

    public init(socPct: Double, source: String, confidence: String, recordedAt: String) {
        self.socPct = socPct
        self.source = source
        self.confidence = confidence
        self.recordedAt = recordedAt
    }
}

public struct EvDetectedChargeCandidate: Codable, Equatable, Identifiable, Sendable {
    public let vehicleJobId: String
    public let vehicleName: String
    public let estimatedSocPct: Double

    public var id: String { vehicleJobId }

    public init(vehicleJobId: String, vehicleName: String, estimatedSocPct: Double) {
        self.vehicleJobId = vehicleJobId
        self.vehicleName = vehicleName
        self.estimatedSocPct = estimatedSocPct
    }
}

public struct EvDetectedChargePrompt: Codable, Equatable, Sendable {
    public let vehicleJobId: String
    public let vehicleName: String
    public let addedWallKwh: Double
    public let estimatedSocPct: Double
    public let chargeEndedAt: String
    public let candidates: [EvDetectedChargeCandidate]

    public init(
        vehicleJobId: String, vehicleName: String, addedWallKwh: Double,
        estimatedSocPct: Double, chargeEndedAt: String, candidates: [EvDetectedChargeCandidate]
    ) {
        self.vehicleJobId = vehicleJobId
        self.vehicleName = vehicleName
        self.addedWallKwh = addedWallKwh
        self.estimatedSocPct = estimatedSocPct
        self.chargeEndedAt = chargeEndedAt
        self.candidates = candidates
    }
}

public struct EvDailyDrivingTotal: Codable, Equatable, Sendable {
    public let date: String
    public let totalWallKwh: Double
    public let tripCount: Int

    public init(date: String, totalWallKwh: Double, tripCount: Int) {
        self.date = date
        self.totalWallKwh = totalWallKwh
        self.tripCount = tripCount
    }
}

public struct EvCalendarBillSummary: Codable, Equatable, Sendable {
    public let hasPlannedCharges: Bool
    public let totalPlannedWallKwh: Double
    public let totalEstimatedCost: Double
    public let totalExportCushionKwh: Double
    public let totalGridKwh: Double
    public let currencyCode: String

    public init(
        hasPlannedCharges: Bool, totalPlannedWallKwh: Double,
        totalEstimatedCost: Double, totalExportCushionKwh: Double,
        totalGridKwh: Double, currencyCode: String
    ) {
        self.hasPlannedCharges = hasPlannedCharges
        self.totalPlannedWallKwh = totalPlannedWallKwh
        self.totalEstimatedCost = totalEstimatedCost
        self.totalExportCushionKwh = totalExportCushionKwh
        self.totalGridKwh = totalGridKwh
        self.currencyCode = currencyCode
    }
}

public struct EvCalendarForecast: Codable, Equatable, Sendable {
    public let siteId: String
    public let timeZone: String
    public let currencyCode: String
    public let hasCalendars: Bool
    public let subscriptions: [EvCalendarSubscription]
    public let lastSyncedAt: String?
    public let syncStatus: String?
    public let hasStaleTripEstimates: Bool?
    /// What the owner can do about their trips, or nil when nothing needs doing.
    public let calendarAdvice: String?
    public let detectedCharge: EvDetectedChargePrompt?
    public let vehicles: [EvVehicleChargePlan]
    public let billSummary: EvCalendarBillSummary
    public let generatedAt: String

    public init(
        siteId: String, timeZone: String, currencyCode: String, hasCalendars: Bool,
        subscriptions: [EvCalendarSubscription], lastSyncedAt: String? = nil, syncStatus: String? = nil,
        hasStaleTripEstimates: Bool? = nil, calendarAdvice: String? = nil,
        detectedCharge: EvDetectedChargePrompt? = nil, vehicles: [EvVehicleChargePlan],
        billSummary: EvCalendarBillSummary, generatedAt: String
    ) {
        self.siteId = siteId
        self.timeZone = timeZone
        self.currencyCode = currencyCode
        self.hasCalendars = hasCalendars
        self.subscriptions = subscriptions
        self.lastSyncedAt = lastSyncedAt
        self.syncStatus = syncStatus
        self.hasStaleTripEstimates = hasStaleTripEstimates
        self.calendarAdvice = calendarAdvice
        self.detectedCharge = detectedCharge
        self.vehicles = vehicles
        self.billSummary = billSummary
        self.generatedAt = generatedAt
    }
}

public struct EvCalendarForecastEnvelope: Codable, Equatable, Sendable {
    public let forecast: EvCalendarForecast

    public init(forecast: EvCalendarForecast) {
        self.forecast = forecast
    }
}

public struct EvTripMutationResponse: Codable, Equatable, Sendable {
    public let trips: [EvTripForecast]
    public let forecast: EvCalendarForecast?
    public let ignoredLocations: [EvIgnoredLocation]?

    public init(
        trips: [EvTripForecast],
        forecast: EvCalendarForecast? = nil,
        ignoredLocations: [EvIgnoredLocation]? = nil
    ) {
        self.trips = trips
        self.forecast = forecast
        self.ignoredLocations = ignoredLocations
    }
}

public struct EvSubscriptionMutationResponse: Codable, Equatable, Sendable {
    public let subscription: EvCalendarSubscription
    public let subscriptions: [EvCalendarSubscription]

    public init(subscription: EvCalendarSubscription, subscriptions: [EvCalendarSubscription]) {
        self.subscription = subscription
        self.subscriptions = subscriptions
    }
}

public struct EvSubscriptionsListEnvelope: Codable, Equatable, Sendable {
    public let subscriptions: [EvCalendarSubscription]

    public init(subscriptions: [EvCalendarSubscription]) {
        self.subscriptions = subscriptions
    }
}
