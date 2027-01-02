@testable import PWUsage
import PWUsageCore
import SwiftUI
import Testing

@Suite("Settings navigation")
struct SettingsNavigationIntegrationTests {
    @Test("SwiftUI tab placements map to the settings layout")
    func placements() {
        #expect(SettingsNavigation.Placement(.sidebar) == .sidebar)
        #expect(SettingsNavigation.Placement(.topBar) == .topBar)
        #expect(SettingsNavigation.Placement(.bottomBar) == .bottomBar)
        #expect(SettingsNavigation.Placement(nil) == nil)
    }

    @MainActor
    @Test("Only Settings titles the page Utility; Bill still opens Rate Plans")
    func utilityTitle() {
        let site = MobileSite(id: "home", name: "Oakridge", utility: "Demo utility")
        let actions = TariffTimelineActions.live(DashboardCoordinator(
            siteID: "home", api: DashboardPreviewAPI(mode: .normal), timerInterval: nil))
        let cycle = UtilityBillingCycle(day: 14, save: { _ in })
        #expect(TariffSheet(site: site, actions: actions, billingCycle: cycle).title == "Utility")
        #expect(TariffSheet(site: site, actions: actions).title == "Rate Plans")
    }
}
