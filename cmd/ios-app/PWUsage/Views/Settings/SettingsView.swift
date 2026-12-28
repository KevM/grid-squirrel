import PWUsageCore
import SwiftUI

/// The Settings tab: site, Rate Plans, Solar System, Trmnl, Connections, Account and About
/// (Exit Demo in the demo).
/// Both layouts use the same path, including external Solar System routes.
struct SettingsView: View {
    @Binding var path: [SettingsDestination]
    @State private var showsCategories = false
    @Environment(\.tabBarPlacement) private var placement
    let site: MobileSite
    let apiOrigin: URL?
    @ObservedObject var coordinator: DashboardCoordinator
    let onChooseSite: () -> Void
    let onSignOut: () -> Void
    /// Set in the demo, where it replaces Account. Nothing is lost by leaving,
    /// so it asks no confirmation.
    var onExitDemo: (() -> Void)?
    /// The site's onboarding status from the server; nil without solar history.
    var siteHistory: SiteHistoryStatus?
    var siteHistoryDebug: SiteHistoryDebugActions?
    var onLocationSaved: () -> Void = {}
    /// Saves the site's billing day.
    var onSaveBillingDay: (Int) async throws -> Void = { _ in }
    var onRevealSeen: () -> Void = {}
    /// Solar System appeared (`true`) or went away (`false`).
    var onWatchingSolarSystem: (Bool) -> Void = { _ in }
    /// The server's full-history access and its opt-in; nil in the demo and without available history.
    var fullHistory: FullHistoryModel?
    /// On-device solar health model for the demo.
    var solarHealth: SolarHealthModel?
    /// Where the Trmnl screen reads from; nil hides the row (for example in isolated previews).
    var trmnl: TrmnlSettingsAccess?
    /// Where the Connections screen reads from; nil hides the row (the demo, isolated previews).
    var connections: ConnectionsSettingsAccess?
    /// The optional web fallback. Local sign-out is available with either sign-in flow.
    var accountURL: URL?

    var passkeys: PasskeyService?
    /// Loaded when Settings opens, for the row's device count, and handed to the Trmnl screen.
    @State private var trmnlModel: TrmnlSettingsModel?
    /// Whether the owner edited the solar system; read again on return from the Solar System screen.
    @State private var hasManualLayout = false

    var body: some View {
        AdaptiveTab { layout in
            let navigation = SettingsNavigation(layout: layout, placement: placement)
            if navigation == .list {
                NavigationStack(path: $path) {
                    compactList
                        .navigationTitle("Settings")
                        .inlineNavigationTitle()
                        .navigationDestination(for: SettingsDestination.self) { detail($0) }
                }
            } else {
                HStack(spacing: 0) {
                    if case let .split(width) = navigation {
                        sidebar.frame(width: width)
                        Divider()
                    }
                    NavigationStack {
                        detail(path.last ?? .billingDay)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(SectionTheme.groupedBackground)
                            .toolbar {
                                if navigation == .appSidebar {
                                    ToolbarItem(placement: .topBarLeading) { categoryPicker }
                                }
                            }
                    }
                    .id(path.last ?? .billingDay)
                    .frame(maxWidth: SectionTheme.maxContentWidth)
                }
                // Center the detail in the remaining space in both modes. The
                // app sidebar takes roughly the space of the category column.
                .frame(maxWidth: .infinity)
                .background(SectionTheme.groupedBackground)
            }
        }
        .task(id: site.id) { await loadTrmnlDevices() }
        .task(id: site.id) { await coordinator.refreshSolarAnalysis() }
    }

    private var compactList: some View {
        List {
            siteSection
            Section {
                NavigationLink(value: SettingsDestination.billingDay) {
                    LabeledContent {
                        Text(BillingDayPresentation.rowValue(day: site.billingDay))
                    } label: {
                        Label(BillingDayPresentation.settingTitle, systemImage: "calendar")
                    }
                }
                .accessibilityIdentifier("settings.billing-day")
                NavigationLink(value: SettingsDestination.ratePlans) {
                    Label("Rate Plans", systemImage: "list.bullet.rectangle")
                }
                NavigationLink(value: SettingsDestination.solarSystem()) {
                    LabeledContent {
                        HStack(spacing: 6) {
                            if solarHealth?.hasUnreadFinding == true || coordinator.hasUnreadSolarAnalysisFinding {
                                Circle()
                                    .fill(Color.emphasis)
                                    .frame(width: 8, height: 8)
                                    .accessibilityLabel("New finding")
                            }
                            if siteHistory != nil || hasManualLayout {
                                Text(SiteHistoryPresentation(
                                    status: siteHistory, now: .now, hasManualLayout: hasManualLayout).rowValue)
                            }
                        }
                    } label: {
                        Label("Solar System", systemImage: "sun.max")
                    }
                }
                .accessibilityIdentifier("settings.solar-system")
                if trmnl != nil {
                    NavigationLink(value: SettingsDestination.trmnl) {
                        LabeledContent {
                            if let count = trmnlModel?.connectedDeviceCount {
                                Text(TrmnlPresentation.deviceCountLabel(count))
                            }
                        } label: {
                            Label(TrmnlPresentation.title, systemImage: "rectangle.on.rectangle")
                        }
                    }
                    .accessibilityIdentifier("settings.trmnl")
                }
                if connections != nil {
                    NavigationLink(value: SettingsDestination.connections) {
                        Label(ConnectionsPresentation.title, systemImage: "link")
                    }
                    .accessibilityIdentifier("settings.connections")
                }
                if coordinator.evCalendarAPI != nil {
                    NavigationLink(value: SettingsDestination.evCalendars) {
                        Label("EV Calendars", systemImage: "calendar.badge.clock")
                    }
                    .accessibilityIdentifier("settings.ev-calendars")
                }
                if onExitDemo == nil {
                    NavigationLink(value: SettingsDestination.account) {
                        Label(AccountSettingsPresentation.title, systemImage: "person.crop.circle")
                    }
                    .accessibilityIdentifier("settings.account")
                }
                NavigationLink(value: SettingsDestination.about) {
                    Label("About", systemImage: "info.circle")
                }
            }
            exitSection
        }
        .task(id: site.id) { hasManualLayout = await coordinator.manualLayoutRecord()?.manualLayout != nil }
    }

    private var siteSection: some View {
        Section("Site") { siteButton }
    }

    private var siteButton: some View {
        Button(action: onChooseSite) {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(site.name).font(.body.weight(.semibold)).foregroundStyle(.primary)
                    if site.homeAdminNoticeKey != nil {
                        Text("You’re the home admin").font(.subheadline)
                    }
                    Text(site.utility).font(.footnote).foregroundStyle(.secondary)
                }
                Spacer(minLength: 4)
                Image(systemName: "chevron.right")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(.tertiary)
                    .accessibilityHidden(true)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityHint("Choose a different site")
    }

    @ViewBuilder private var exitSection: some View {
        if let onExitDemo {
            Section {
                Button("Exit Demo", action: onExitDemo)
            }
        }
    }

    // The system can drop the tab sidebar footer on a tab change. Keep a
    // category switcher on the detail page independent of that footer.
    private var categoryPicker: some View {
        Button {
            showsCategories = true
        } label: {
            HStack(spacing: 6) {
                Text("Settings")
                Image(systemName: "chevron.down").font(.caption.bold())
            }
        }
        .accessibilityLabel("Choose settings category")
        .popover(isPresented: $showsCategories) {
            ScrollView {
                categories(deviceCount: trmnlModel?.connectedDeviceCount) { showsCategories = false }
                    .padding(12)
            }
            .frame(width: 300, height: 540)
            .presentationCompactAdaptation(.popover)
        }
    }

    func categories(deviceCount: Int? = nil, onSelect: @escaping () -> Void = {}) -> SettingsCategories {
        SettingsCategories(
            path: $path, hasTrmnl: trmnl != nil, hasConnections: connections != nil,
            hasCalendars: coordinator.evCalendarAPI != nil,
            unread: solarHealth?.hasUnreadFinding == true || coordinator.hasUnreadSolarAnalysisFinding,
            exitDemo: onExitDemo, deviceCount: deviceCount, onSelect: onSelect)
    }

    private var sidebar: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 8) {
                Text("Settings").font(.title2.bold()).padding(.horizontal, 12)
                siteButton.padding(12)
                Divider()
                categories(deviceCount: trmnlModel?.connectedDeviceCount)
            }
            .padding(16)
        }
    }

    @ViewBuilder private func detail(_ destination: SettingsDestination) -> some View {
        switch destination {
        case .ratePlans:
            TariffSheet(
                site: site,
                actions: .live(coordinator)
            )
            .id(site.id)
        case .solarSystem(let launch):
            SolarSystemView(
                coordinator: coordinator, site: site, status: siteHistory, debugActions: siteHistoryDebug,
                launch: launch,
                onLocationSaved: onLocationSaved,
                onRevealSeen: onRevealSeen, onWatchingChanged: onWatchingSolarSystem,
                fullHistory: fullHistory, solarHealth: solarHealth)
        case .billingDay:
            BillingDaySettingsView(site: site, save: onSaveBillingDay)
                .frame(maxWidth: 640)
                .id(site.id)
        case .trmnl:
            if trmnl != nil, let trmnlModel {
                TrmnlSettingsView(model: trmnlModel)
                    .id(site.id)
            }
        case .connections:
            if let connections {
                ConnectionsSettingsView(siteID: site.id, access: connections)
                    .id(site.id)
            }
        case .evCalendars:
            EvCalendarSettingsView(coordinator: coordinator, siteID: site.id)
                .id(site.id)
        case .account:
            accountDetail
        case .about:
            AboutSheet(apiOrigin: apiOrigin)
        }
    }

    @ViewBuilder private var accountDetail: some View {
        if onExitDemo == nil {
            AccountSettingsView(accountURL: accountURL, passkeys: passkeys, onSignOut: onSignOut)
        }
    }

    /// Counts the site's Trmnl devices for the row. Only devices: the previews wait for the Trmnl screen.
    private func loadTrmnlDevices() async {
        guard let trmnl else { return }
        let model = TrmnlSettingsModel.forSite(site.id, api: trmnl.api, retaining: trmnlModel)
        trmnlModel = model
        await model.reloadDevices()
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
    case ratePlans
    case billingDay
    case solarSystem(SolarSystemLaunch? = nil)
    case trmnl
    case connections
    case evCalendars
    case account
    case about
}

#if DEBUG
    #Preview("Settings") {
        SettingsView(
            path: .constant([]), site: MobileSite(id: "preview-home", name: "Sample home", utility: "Demo utility"),
            apiOrigin: AppConfiguration.debugFallbackAPIOrigin,
            coordinator: DashboardCoordinator(siteID: "preview-home",
                                              api: DashboardPreviewAPI(mode: .normal),
                                              timerInterval: nil),
            onChooseSite: {},
            onSignOut: {}
        )
    }
#endif
