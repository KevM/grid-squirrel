import Foundation
import Observation
import PWUsageCore

/// The site ids whose Home accessory the owner dismissed with Not now. Only the accessory is hidden;
/// Bill and Solar System keep offering the same setup. A second store (`historyOffer`) holds the
/// history offer's dismissals, shared by the accessory and the Rate Plans card.
@MainActor
@Observable
final class RateEstimatesAccessoryDismissals {
    static let defaultsKey = "rateEstimates.accessoryDismissedSiteIDs"
    static let historyOfferDefaultsKey = "rateHistory.offerDismissedSiteIDs"

    /// The one history-offer store the Home accessory and the Rate Plans card both read, so a Not Now on
    /// either hides both at once.
    static let sharedHistoryOffer = historyOffer()

    static func historyOffer(defaults: UserDefaults = .standard) -> RateEstimatesAccessoryDismissals {
        RateEstimatesAccessoryDismissals(defaults: defaults, key: historyOfferDefaultsKey)
    }

    private(set) var dismissedSiteIDs: Set<String>
    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private let key: String

    init(defaults: UserDefaults = .standard, key: String = RateEstimatesAccessoryDismissals.defaultsKey) {
        self.defaults = defaults
        self.key = key
        dismissedSiteIDs = Set(defaults.stringArray(forKey: key) ?? [])
    }

    func isDismissed(siteID: String) -> Bool {
        dismissedSiteIDs.contains(siteID)
    }

    func dismiss(siteID: String) {
        guard dismissedSiteIDs.insert(siteID).inserted else { return }
        defaults.set(dismissedSiteIDs.sorted(), forKey: key)
    }
}
