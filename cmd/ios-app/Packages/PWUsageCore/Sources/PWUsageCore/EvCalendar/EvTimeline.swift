/// Member-scoped, transient projection. Reject unsupported versions and keep Retry available.
public struct EvTimeline: Decodable, Equatable, Sendable {
    public enum Version: Int, Decodable, Sendable {
        case first = 1
    }

    public enum Kind: String, Decodable, Sendable {
        case trip, charge, other
    }

    public enum Endpoint: String, Decodable, Sendable {
        case home, stop, unknown
    }

    public enum Quality: String, Decodable, Sendable {
        case estimated, partial, unknown
    }

    public struct Point: Decodable, Equatable, Sendable {
        public let key: String
        public let kind: Kind
        public let tripId: Int?
        public let sessionKey: String?
        public let startAt: String
        public let endAt: String?
        public let beforePct: Double?
        public let afterPct: Double?
        public let endpoint: Endpoint
        public let quality: Quality
        public internal(set) var temperatureAdjusted: Bool?
    }

    public struct Session: Decodable, Equatable, Sendable {
        public let key: String
        public let charge: EvPlannedChargeSession
    }

    public struct Day: Decodable, Equatable, Sendable {
        public let date: String
        public let endPct: Double?
    }

    public let version: Version
    public let vehicleJobId: String
    public let timeZone: String
    public let currencyCode: String
    public let revision: String
    public let previewToken: String?
    public let asOf: String
    public let validUntil: String
    public let coverageEnd: String
    public let status: String
    public let needsChargingStop: Bool
    public let anchorAt: String?
    public let currentPct: Double
    public let floorPct: Double
    public let points: [Point]
    public let days: [Day]
    public let sessions: [Session]
    public let firstShortfallAt: String?
    public let reasonTripId: Int?
}
