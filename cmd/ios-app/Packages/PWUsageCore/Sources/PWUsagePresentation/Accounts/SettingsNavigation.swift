import Foundation

enum SettingsNavigation: Equatable {
    case list, appSidebar, split(CGFloat)

    enum Placement { case sidebar, topBar, bottomBar }

    init(layout: TabLayout, placement: Placement?) {
        if placement == .sidebar {
            self = .appSidebar
        } else if placement == .topBar, layout != .compact {
            self = .split(layout == .wide ? 320 : 300)
        } else {
            self = .list
        }
    }
}

/// A launch belongs to the navigation path, so replacing the detail view on resize
/// cannot replay it. Consuming an action must leave the path's identity unchanged.
@MainActor
final class SolarSystemLaunch: Hashable {
    private var location: Bool
    private var fullHistory: Bool

    init(location: Bool, fullHistory: Bool) {
        self.location = location
        self.fullHistory = fullHistory
    }

    func takeLocation() -> Bool {
        defer { location = false }
        return location
    }

    func takeFullHistory() -> Bool {
        defer { fullHistory = false }
        return fullHistory
    }

    nonisolated static func == (lhs: SolarSystemLaunch, rhs: SolarSystemLaunch) -> Bool { lhs === rhs }
    nonisolated func hash(into hasher: inout Hasher) { hasher.combine(ObjectIdentifier(self)) }
}

enum SettingsDestination: Hashable {
    case utility
    case solarSystem(SolarSystemLaunch? = nil)
    case trmnl
    case connections
    case evCalendars
    case account
    case tesla
    case about
    /// The page shown beside the categories before one is chosen.
    static let initial: Self = .utility

    static func integration(hasConnections: Bool, hasTrmnl: Bool) -> Self? {
        if hasConnections { return .connections }
        return hasTrmnl ? .trmnl : nil
    }

    /// Keep launch options in the path while highlighting the parent category.
    var category: Self {
        if case .solarSystem = self { return .solarSystem() }
        return self
    }
}

extension Array where Element == SettingsDestination {
    /// The split view renders the first destination as its root. Push only its children.
    var detailPath: [Element] {
        get { Array(dropFirst()) }
        set { self = [first ?? .initial] + newValue }
    }
}
