#if canImport(FoundationEssentials)
    import FoundationEssentials
#else
    import Foundation
#endif

/// Read-only household information. A shared trip has no appointment or calendar identifier.
public struct SharedHomeSummary: Codable, Equatable, Sendable {
    public struct Trip: Codable, Equatable, Sendable {
        public let departure: String
        public var departureDate: Date? { EvChargeNotificationPlanner.parseISO(departure) }
        public let vehicle: String
        public let energy: Double?
    }

    public let members: [String]
    public let integrations: [String]
    public let trips: [Trip]

    public func updateDates(from now: Date) -> [Date] {
        [now] + Set(trips.compactMap(\.departureDate).filter { $0 > now }).sorted()
    }
}
