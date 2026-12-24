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

    public func canRestore(scope: String?, cachedSites: Set<String>, at now: Date) -> Bool {
        !self.scope.isEmpty && self.scope == scope && cachedSites == siteIDs && verifiedAt <= now && now < expiresAt
    }

    public func permits(_ siteID: String, at now: Date) -> Bool {
        !scope.isEmpty && siteIDs.contains(siteID) && verifiedAt <= now && now < expiresAt
    }

    public func permitsActivity(siteID: String, scope: String?, at now: Date) -> Bool {
        self.scope == scope && permits(siteID, at: now)
    }

    public func timeline(_ dates: [Date]) -> [Date] {
        dates.filter { verifiedAt <= $0 && $0 < expiresAt } + [expiresAt]
    }
}
