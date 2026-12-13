import SwiftUI

extension SolarSystemView {
    static let fullHistoryID = "solar-system-full-history"

    /// Its own section near the top, so the load is easy to find; empty until the access state loads.
    @ViewBuilder
    var fullHistorySection: some View {
        if let fullHistory, fullHistory.access != nil {
            Section {
                FullHistoryControls(model: fullHistory, installed: siteInstalled, onAction: runHistoryAction)
            }
            .id(Self.fullHistoryID)
        }
    }

    /// The site's install day ("yyyy-MM-dd") for the Full History offer.
    var siteInstalled: String? { coordinator.savingsTimeline?.systemCosts?.siteInstalled }

    /// Opened from the accessory: scroll to the section once per visit, after the access state has loaded so
    /// the section exists to scroll to.
    func focusFullHistoryIfAsked(_ proxy: ScrollViewProxy, done: Binding<Bool>) {
        guard focusesFullHistory, !done.wrappedValue, fullHistory?.access != nil else { return }
        done.wrappedValue = true
        withAnimation { proxy.scrollTo(Self.fullHistoryID, anchor: .top) }
    }
}
