import Foundation
import Observation
import PWUsageCore

/// The sites whose tab accessory offer of the full history was dismissed on this device. Only the accessory
/// is hidden; the Full History row on Solar System keeps offering the load.
@MainActor
@Observable
final class FullHistoryOfferDismissals {
    @ObservationIgnored private let preferences: FullHistoryPreferences
    private var dismissedSiteIDs: Set<String> = []

    init(defaults: UserDefaults = .standard) {
        preferences = FullHistoryPreferences(defaults: defaults)
    }

    func isDismissed(siteID: String) -> Bool {
        dismissedSiteIDs.contains(siteID) || preferences.isOfferDismissed(siteID: siteID)
    }

    func dismiss(siteID: String) {
        preferences.dismissOffer(siteID: siteID)
        dismissedSiteIDs.insert(siteID)
    }
}
