import Foundation
@testable import PWUsage
import SwiftUI
import Testing

struct PowerwallSummaryTests {
    @MainActor
    @Test("Powerwall installation moves below the equipment when the full line is too wide")
    func installationWrapping() {
        let equipment = AccountDetails.Powerwall(
            count: 2, model: "Powerwall 3", installed: "2024-01-02", systemDate: nil
        )
        let view = PowerwallSummary(equipment: equipment)
            .environment(\.locale, Locale(identifier: "en_US"))
            .dynamicTypeSize(.large)
        let host = UIHostingController(rootView: view)
        let wide = host.sizeThatFits(in: CGSize(width: 500, height: 200))
        let narrow = host.sizeThatFits(in: CGSize(width: 175, height: 200))
        #expect(wide.width > 175)
        #expect(narrow.width <= 175)
        #expect(narrow.height > wide.height)
    }
}
