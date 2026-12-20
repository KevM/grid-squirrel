import Foundation

/// Only a current, successful authorized-sites response may create this record.
public struct OfflineAccess: Codable, Equatable, Sendable {
    public let id: UUID
    public let scope: String
    public let siteIDs: Set<String>
    public let verifiedAt: Date
    public var expiresAt: Date { verifiedAt.addingTimeInterval(7 * 86400) }

    public init(scope: String, siteIDs: Set<String>, verifiedAt: Date) {
        id = UUID()
        self.scope = scope
        self.siteIDs = siteIDs
        self.verifiedAt = verifiedAt
    }

    public func permits(_ siteID: String, at now: Date) -> Bool {
        !scope.isEmpty && siteIDs.contains(siteID) && verifiedAt <= now && now < expiresAt
    }

    public func timeline(_ dates: [Date]) -> [Date] {
        dates.filter { $0 < expiresAt } + [expiresAt]
    }
}
