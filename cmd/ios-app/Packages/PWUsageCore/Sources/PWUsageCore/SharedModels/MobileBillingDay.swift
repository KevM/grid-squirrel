import Foundation

/// The server's answer to saving a site's billing day.
public struct MobileBillingDay: Codable, Equatable, Sendable {
    /// Days a bill can start on. Months with fewer days start on their last day.
    public static let validDays = 1 ... 31

    public let billingDay: Int
    public let billingDayConfirmed: Bool

    public init(billingDay: Int, billingDayConfirmed: Bool) {
        self.billingDay = billingDay
        self.billingDayConfirmed = billingDayConfirmed
    }
}

public protocol MobileBillingDayAPI: Sendable {
    func setBillingDay(siteID: String, day: Int) async throws -> MobileBillingDay
}
