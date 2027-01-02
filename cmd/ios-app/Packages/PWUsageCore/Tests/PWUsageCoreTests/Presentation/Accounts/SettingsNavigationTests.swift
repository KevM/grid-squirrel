@testable import PWUsagePresentation
import Testing

@Suite("Settings navigation")
struct SettingsNavigationTests {
    @Test("The app sidebar owns categories regardless of remaining detail width",
          arguments: [TabLayout.compact, .regular, .wide])
    func sidebar(layout: TabLayout) {
        #expect(SettingsNavigation(layout: layout, placement: .sidebar) == .appSidebar)
    }

    @Test("Only a top tab bar with enough room gets a separate column")
    func split() {
        #expect(SettingsNavigation(layout: .compact, placement: .topBar) == .list)
        #expect(SettingsNavigation(layout: .regular, placement: .topBar) == .split(300))
        #expect(SettingsNavigation(layout: .wide, placement: .topBar) == .split(320))
        #expect(SettingsNavigation(layout: .wide, placement: .bottomBar) == .list)
        #expect(SettingsNavigation(layout: .wide, placement: nil) == .list)
    }

    @Test("Connections groups displays, with direct display access in demo")
    func integrations() {
        #expect(SettingsDestination.integration(hasConnections: true, hasTrmnl: true) == .connections)
        #expect(SettingsDestination.integration(hasConnections: true, hasTrmnl: false) == .connections)
        #expect(SettingsDestination.integration(hasConnections: false, hasTrmnl: true) == .trmnl)
        #expect(SettingsDestination.integration(hasConnections: false, hasTrmnl: false) == nil)
    }

    @Test("Split navigation preserves the parent when opening and leaving a connection",
          arguments: [SettingsDestination.trmnl, .tesla])
    func connectionDetail(child: SettingsDestination) {
        var path: [SettingsDestination] = [.connections, child]
        #expect(path.detailPath == [child])
        path.detailPath.removeLast()
        #expect(path == [.connections])
        path.detailPath.append(child)
        #expect(path == [.connections, child])
    }

    @MainActor
    @Test("External Solar System routes select the matching category")
    func solarRoute() {
        let route = SettingsDestination.solarSystem(SolarSystemLaunch(location: false, fullHistory: true))
        #expect(route.category == .solarSystem())
    }

    @MainActor
    @Test("Utility is the first settings page and is its own category")
    func utilityIsInitial() {
        #expect(SettingsDestination.initial == .utility)
        #expect(SettingsDestination.utility.category == .utility)
    }

    @MainActor
    @Test("Solar launch actions are independent, consumed once and preserve route identity")
    func launchActions() {
        let launch = SolarSystemLaunch(location: true, fullHistory: true)
        let routes: Set<SettingsDestination> = [.solarSystem(launch)]
        #expect(launch.takeLocation())
        #expect(!launch.takeLocation())
        #expect(launch.takeFullHistory())
        #expect(!launch.takeFullHistory())
        #expect(routes.contains(.solarSystem(launch)))
        #expect(!routes.contains(.solarSystem(SolarSystemLaunch(location: false, fullHistory: false))))
    }

    @Test("Pushing into an empty split view retains the default root")
    func emptyDetail() {
        var path: [SettingsDestination] = []
        path.detailPath.append(.tesla)
        #expect(path == [.utility, .tesla])
    }
}
