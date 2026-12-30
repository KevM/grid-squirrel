@testable import PWUsage
import PWUsageCore
import SwiftUI
import Testing
import UIKit

@Suite("Utility settings layout")
@MainActor
struct UtilitySettingsLayoutTests {
    @Test("Bill start day can be scrolled to when rate plans fail to load on a short screen")
    func failedLoadScrolls() async throws {
        var actions = TariffTimelineActions.live(DashboardCoordinator(
            siteID: "home", api: DashboardPreviewAPI(mode: .normal), timerInterval: nil))
        var loads = 0
        actions.load = {
            loads += 1
            throw URLError(.notConnectedToInternet)
        }
        let page = TariffSheet(
            site: MobileSite(id: "home", name: "Oakridge", utility: "Demo utility"), actions: actions,
            billingCycle: UtilityBillingCycle(day: 14, save: { _ in }))
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 852, height: 280))
        window.rootViewController = UIHostingController(rootView: page)
        window.isHidden = false
        defer { window.isHidden = true }

        try await eventually { loads > 0 }
        try await eventually(timeout: .seconds(5)) {
            window.layoutIfNeeded()
            guard let scroll = Self.scrollView(in: window) else { return false }
            return scroll.contentSize.height > scroll.bounds.height
        }
    }

    private static func scrollView(in view: UIView) -> UIScrollView? {
        if let scroll = view as? UIScrollView { return scroll }
        return view.subviews.lazy.compactMap { scrollView(in: $0) }.first
    }
}
