import Foundation

/// Site-scoped accessory and finish history. Clear both on sign-out.
public struct FullHistoryPreferences {
    private static let finish = "fullHistory.doneSeen."
    private static let offer = "fullHistory.offerDismissed."
    private let defaults: UserDefaults

    public init(defaults: UserDefaults) {
        self.defaults = defaults
    }

    public func isOfferDismissed(siteID: String) -> Bool {
        defaults.bool(forKey: Self.offer + siteID)
    }

    public func dismissOffer(siteID: String) {
        defaults.set(true, forKey: Self.offer + siteID)
    }

    public func lastSeen(siteID: String) -> Date? {
        defaults.object(forKey: Self.finish + siteID) as? Date
    }

    public func markSeen(_ date: Date, siteID: String) {
        defaults.set(date, forKey: Self.finish + siteID)
    }

    public func clear() {
        for key in defaults.dictionaryRepresentation().keys
            where key.hasPrefix(Self.finish) || key.hasPrefix(Self.offer) {
            defaults.removeObject(forKey: key)
        }
    }
}
