import SwiftUI

enum SettingsNavigation: Equatable {
    case list, appSidebar, split(CGFloat)

    init(layout: TabLayout, placement: TabBarPlacement?) {
        if placement == .sidebar {
            self = .appSidebar
        } else if placement == .topBar, layout != .compact {
            self = .split(layout == .wide ? 320 : 300)
        } else {
            self = .list
        }
    }
}

/// Shared by the app sidebar footer and the column beside a top tab bar.
struct SettingsCategories: View {
    @Binding var path: [SettingsDestination]
    let integration: SettingsDestination?
    let hasCalendars: Bool
    let unread: Bool
    let exitDemo: (() -> Void)?
    var deviceCount: Int?
    var onSelect: () -> Void = {}

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            heading("Energy")
            row(.utility, "Utility", "building.2")
                .accessibilityIdentifier("settings.utility")
            row(.solarSystem(), "Solar System", "sun.max")
                .accessibilityIdentifier("settings.solar-system")
            if integration != nil || hasCalendars {
                heading("Integrations")
                if integration == .trmnl {
                    row(.trmnl, TrmnlPresentation.title, "rectangle.on.rectangle")
                        .accessibilityIdentifier("settings.trmnl")
                }
                if integration == .connections {
                    row(.connections, ConnectionsPresentation.title, "link")
                        .accessibilityIdentifier("settings.connections")
                }
                if hasCalendars { row(.evCalendars, "EV Calendars", "calendar.badge.clock") }
            }
            heading("App")
            if exitDemo == nil { row(.account, AccountSettingsPresentation.title, "person.crop.circle") }
            row(.about, "About", "info.circle")
            if let exitDemo {
                Button("Exit Demo", action: exitDemo).padding(12)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func heading(_ title: String) -> some View {
        Text(title)
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(.secondary)
            .padding(.horizontal, 12)
            .padding(.top, 12)
            .padding(.bottom, 4)
            .accessibilityAddTraits(.isHeader)
    }

    private func row(_ destination: SettingsDestination, _ title: String, _ symbol: String) -> some View {
        let selected = (path.first?.category ?? .initial) == destination
        return Button {
            onSelect()
            path = [destination]
        } label: {
            HStack(spacing: 10) {
                Image(systemName: symbol)
                    .frame(width: 23)
                    .foregroundStyle(Color.emphasis)
                    .accessibilityHidden(true)
                Text(title).foregroundStyle(.primary)
                Spacer(minLength: 0)
                if destination == .solarSystem(), unread {
                    Circle().fill(Color.emphasis).frame(width: 8, height: 8).accessibilityLabel("New finding")
                }
                if destination == .trmnl, let deviceCount, deviceCount > 0 {
                    Text(deviceCount, format: .number).foregroundStyle(.secondary)
                }
            }
            .font(.body)
            .padding(.horizontal, 12)
            .frame(minHeight: 44)
            .background(Color.emphasis.opacity(selected ? 0.15 : 0), in: RoundedRectangle(cornerRadius: 12))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

extension SettingsDestination {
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
