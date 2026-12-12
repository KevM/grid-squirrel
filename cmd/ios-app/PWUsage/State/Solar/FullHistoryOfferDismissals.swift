import Foundation
import Observation

/// The sites whose tab accessory offer of the full history was dismissed on this device. Only the accessory
/// is hidden; the Full History row on Solar System keeps offering the load.
@MainActor
@Observable
final class FullHistoryOfferDismissals {
    private static let keyPrefix = "fullHistory.offerDismissed."

    @ObservationIgnored private let defaults: UserDefaults
    private var dismissedSiteIDs: Set<String> = []

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    func isDismissed(siteID: String) -> Bool {
        dismissedSiteIDs.contains(siteID) || defaults.bool(forKey: Self.keyPrefix + siteID)
    }

    func dismiss(siteID: String) {
        defaults.set(true, forKey: Self.keyPrefix + siteID)
        dismissedSiteIDs.insert(siteID)
    }
}
