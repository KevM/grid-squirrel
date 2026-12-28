import PWUsageCore
import SwiftUI

/// The signed-in root: one tab per `AppTab`, with top tabs on iPad and Mac.
/// Sheets that must show over any tab live here, not on a
/// tab's content, so an external launch can clear them from the model.
struct AppTabView: View {
    @ObservedObject var model: PWUsageAppModel
    @ObservedObject var coordinator: DashboardCoordinator
    let site: MobileSite
    @Environment(\.demoMode) private var demoMode
    /// The banner's motion outlives its content, which the tab bar recreates as it updates.
    @State private var bannerClocks = SolarSystemBannerClocks()
    @State private var accessoryDismissals = RateEstimatesAccessoryDismissals()
    @State private var fullHistoryDismissals = FullHistoryOfferDismissals()
    private let historyOfferDismissals = RateEstimatesAccessoryDismissals.sharedHistoryOffer

    var body: some View {
        Group {
            if coordinator.requiresTeslaReconnect && !model.canBrowseSavedHome {
                SignInView(
                    isWorking: model.isSigningIn,
                    message: model.signInMessage,
                    onSignIn: { Task { await model.reconnectTesla() } },
                    presentation: .reconnect
                )
            } else if model.isDemo {
                // Stack the demo bar so the floating tab bar cannot cover it.
                // Ignoring the keyboard keeps the TabView's frame fixed when a sheet's
                // keyboard opens or closes, avoiding a UITabBarController layout loop.
                VStack(spacing: 0) {
                    tabs
                    DemoModeBar { model.presentDemoSheet() }
                }
                .ignoresSafeArea(.keyboard)
            } else {
                tabs.safeAreaInset(edge: .top, spacing: 0) {
                    if coordinator.requiresTeslaReconnect, model.sessionVerified {
                        TeslaReconnectNotice(model: model)
                    }
                }
            }
        }
    }

    private var showsSavedReadings: Bool { !model.isDemo && !model.sessionVerified }

    @ViewBuilder private var tabs: some View {
        // As in Settings: without the beta, the banner would open a screen with nothing to show.
        let status = coordinator.solarLayoutStatus == .disabled ? nil : model.siteHistoryStatus
        let presentation = SiteHistoryPresentation(status: status, now: .now)
        if #available(iOS 26.1, *) {
            let banner = SolarSystemBannerModel(presentation: presentation, status: status)
            let showsBanner = presentation.showsBanner && !model.isDemo && !model.isShowingSolarSystem
            // One accessory slot: a running Battery Saver session outranks the banner on its own tab.
            let hold = model.selectedTab == .smartShift
                ? BatteryHoldAccessoryModel(state: coordinator.batteryHold, now: .now) : nil
            // Loading the full history is the owner's choice and runs after the layout import.
            let deep = fullHistoryAccessory
            // Setup for estimated rate plans comes last: it yields to every history accessory.
            let guide = coordinator.savingsTimeline?.estimates?.historyGuide
            let estimate = RateEstimatesAccessoryRule.prompt(
                RateEstimatesPresentation.prompt(coordinator.savingsTimeline?.estimates),
                historyOffer: guide != nil,
                selectedTab: model.selectedTab,
                isDemo: model.isDemo,
                isDismissed: accessoryDismissals.isDismissed(siteID: site.id),
                isHistoryOfferDismissed: historyOfferDismissals.isDismissed(siteID: site.id),
                yieldsTo: hold != nil || deep != nil || showsBanner
            )
            let enabled = showsSavedReadings || (!coordinator.requiresTeslaReconnect
                && (hold != nil || deep != nil || showsBanner || estimate != nil))
            tabView.tabViewBottomAccessory(isEnabled: enabled) {
                if showsSavedReadings {
                    SavedReadingsAccessory(updated: model.cachedUpdate)
                } else if let hold {
                    BatteryHoldAccessory(model: hold) { coordinator.isBatteryHoldSheetPresented = true }
                } else if let deep {
                    FullHistoryAccessory(
                        kind: deep.kind, detail: deep.detail,
                        onOpen: { model.openSolarSystem(focusingFullHistory: true) },
                        onDismiss: { dismissFullHistory(deep.kind) }
                    )
                    .onAppear { if deep.kind == .done { model.siteHistory?.fullHistory.markFinishNoticeSeen() } }
                } else if showsBanner {
                    SolarSystemBanner(model: banner, clocks: bannerClocks) {
                        model.openSolarSystem(focusingLocation: banner.mode == .needsLocation)
                    }
                    .onAppear { model.setWatchingSolarSetup(.banner, true) }
                    .onDisappear { model.setWatchingSolarSetup(.banner, false) }
                } else if let estimate {
                    RateEstimatesAccessory(
                        kind: estimate,
                        utilityName: coordinator.savingsTimeline?.estimates?.utilityName,
                        historyStart: guide?.historyStart,
                        onOpen: { open(estimate) },
                        onDismiss: { dismiss(estimate) }
                    )
                }
            }
            .onChange(of: banner.days, initial: true) { bannerClocks.observe(days: banner.days, now: .now) }
        } else {
            VStack(spacing: 0) {
                tabView
                if showsSavedReadings {
                    SavedReadingsAccessory(updated: model.cachedUpdate)
                        .padding(.vertical, 6)
                }
            }
        }
    }

    /// The accessory for the full history: the offer, the progress while it loads, and the finish notice.
    private var fullHistoryAccessory: (kind: FullHistoryAccessoryKind, detail: String)? {
        guard !model.isDemo, !model.isShowingSolarSystem, let fullHistory = model.siteHistory?.fullHistory,
              let access = fullHistory.access,
              let kind = FullHistoryAccessoryKind.resolve(
                  access,
                  isOfferDismissed: fullHistoryDismissals.isDismissed(siteID: site.id),
                  finishNotice: fullHistory.finishNotice)
        else { return nil }
        let detail = kind == .done
            ? fullHistory.finishNotice?.text ?? ""
            : FullHistoryPresentation(
                access: access, installed: coordinator.savingsTimeline?.systemCosts?.siteInstalled
            ).accessoryDetail
        return (kind, detail)
    }

    /// The offer is dismissed per site; the finish notice is closed for this session.
    private func dismissFullHistory(_ kind: FullHistoryAccessoryKind) {
        if kind == .done {
            model.siteHistory?.fullHistory.dismissFinishNotice()
        } else {
            fullHistoryDismissals.dismiss(siteID: site.id)
        }
    }

    private var tabContent: some View {
        TabView(selection: Binding(get: { model.selectedTab }, set: { model.selectTab($0) })) {
            ForEach(AppTab.allCases) { tab in
                Tab(tab.title, systemImage: tab.systemImage, value: tab) {
                    // An external launch (widget or Battery Saver control) rebuilds
                    // each tab's stack to drop old paths and modals. The id goes here, never on the
                    // TabView, so the sidebar keeps its shown/collapsed state.
                    stack(for: tab)
                        .id(model.externalNavigationID)
                }
            }
        }
    }

    @ViewBuilder private var platformTabs: some View {
        if ProcessInfo.processInfo.isiOSAppOnMac || UIDevice.current.userInterfaceIdiom == .pad {
            tabContent.tabViewStyle(.tabBarOnly)
        } else {
            tabContent
                .tabViewStyle(.sidebarAdaptable)
                .defaultAdaptableTabBarPlacement(.sidebar)
                .tabViewSidebarHeader { siteHeader }
                .tabViewSidebarFooter {
                    if model.selectedTab == .settings {
                        settings.categories()
                    }
                }
        }
    }

    private var tabView: some View {
        platformTabs
            .sheet(item: $coordinator.presentedSheet) { sheet in
                switch sheet {
                case .batteryHold:
                    BatteryHoldSheet(coordinator: coordinator, site: site)
                case .confirmCountry:
                    estimateSetupSheet(.confirmCountry)
                case .chooseUtility:
                    estimateSetupSheet(.pickUtility)
                case .choosePlan:
                    estimateSetupSheet(.pickPlan)
                case .rateHistory:
                    rateHistorySheet
                }
            }
            .sheet(isPresented: $model.isSitePickerPresented) {
                SitePickerView(sites: model.sites, selectedSiteID: site.id) { selected in
                    model.selectSite(selected)
                    model.isSitePickerPresented = false
                }
                .presentationDetents(model.sites.count > 4 ? [.medium, .large] : [.medium])
            }
            .sheet(item: billingDayPromptBinding) { prompted in
                BillingDayPromptSheet(
                    site: prompted,
                    save: { try await model.saveBillingDay($0, siteID: prompted.id) },
                    onNotNow: model.dismissBillingDayPrompt
                )
                .presentationDetents([.large])
            }
            .sheet(isPresented: $model.isDemoSheetPresented) {
                DemoModeSheet(
                    onSignIn: { demoMode?.exitAndSignIn() },
                    onKeepExploring: { model.isDemoSheetPresented = false }
                )
            }
    }

    @ViewBuilder private func stack(for tab: AppTab) -> some View {
        if tab == .settings {
            content(for: tab)
        } else {
            NavigationStack { content(for: tab) }
        }
    }

    @ViewBuilder private func content(for tab: AppTab) -> some View {
        switch tab {
        case .home:
            AdaptiveTab { layout in
                DashboardView(coordinator: coordinator, site: site, onOpenTab: model.selectTab,
                              onRefresh: { await model.refreshDashboard() }, layout: layout)
            }
        case .bill:
            AdaptiveTab { layout in
                BillView(coordinator: coordinator, site: site, layout: layout, isSelected: model.selectedTab == .bill,
                         onOpenSmartShift: { model.selectTab(.smartShift) })
            }
        case .smartShift:
            // Reconnecting the same home replaces its jobs store. Drop drafts and tasks from the old session.
            let store = model.loadProfileStore(siteID: site.id)
            LoadTimingView(coordinator: coordinator, site: site, isSelected: model.selectedTab == .smartShift,
                           profileStore: store)
                .id(ObjectIdentifier(store))
        case .settings:
            settings
        }
    }

    private var settings: SettingsView {
        SettingsView(path: $model.settingsPath, site: site, apiOrigin: model.isDemo ? nil : model.apiOrigin,
                     coordinator: coordinator,
                     onChooseSite: model.openSitePicker,
                     onSignOut: { Task { await model.signOut() } },
                     onExitDemo: model.isDemo ? { demoMode?.exit() } : nil,
                     siteHistory: coordinator.solarLayoutStatus == .disabled ? nil : model.siteHistoryStatus,
                     siteHistoryDebug: siteHistoryDebug,
                     onLocationSaved: model.homeLocationSaved,
                     onSaveBillingDay: { try await model.saveBillingDay($0, siteID: site.id) },
                     onRevealSeen: model.solarSystemRevealSeen,
                     onWatchingSolarSystem: { model.setWatchingSolarSetup(.solarSystem, $0) },
                     fullHistory: coordinator.solarLayoutStatus == .disabled
                         ? nil : model.siteHistory?.fullHistory,
                     solarHealth: coordinator.solarLayoutStatus == .disabled
                         ? nil : model.demoSolarHealth,
                     trmnl: TrmnlSettingsAccess(api: model.api),
                     connections: connectionsAccess,
                     accountURL: AccountSettingsPresentation.accountURL(
                         accountsOn: model.accountsSignIn, isDemo: model.isDemo, apiOrigin: model.apiOrigin),
                     passkeys: model.accountsSignIn && !model.isDemo
                         ? model.accountsAPI.map { model.passkeyService(api: $0) } : nil)
    }

    /// Nil in the demo, which has no connections to manage.
    private var connectionsAccess: ConnectionsSettingsAccess? {
        guard !model.isDemo, let api = model.api as? any MobileConnectionsAPI else { return nil }
        return ConnectionsSettingsAccess(api: api, onSignedOutEverywhere: { Task { await model.signOut() } })
    }

    private func open(_ accessory: RateEstimatesAccessoryKind) {
        switch accessory {
        case .setup(let prompt): coordinator.presentedSheet = .rateEstimates(prompt)
        case .historyOffer: coordinator.presentedSheet = .rateHistory
        }
    }

    private func dismiss(_ accessory: RateEstimatesAccessoryKind) {
        switch accessory {
        case .setup: accessoryDismissals.dismiss(siteID: site.id)
        case .historyOffer: historyOfferDismissals.dismiss(siteID: site.id)
        }
    }

    private var rateHistorySheet: some View {
        let sync = coordinator.savingsTimeline?.teslaSync
        return RatePlanHistorySheet(
            teslaPlanName: sync?.latestTariffName,
            currency: coordinator.savingsTimeline?.currency ?? "USD",
            // The offer that opens this sheet comes from the loaded timeline, so its reference periods are there.
            referencePeriods: coordinator.savingsTimeline?.referencePeriods ?? [],
            load: { try await coordinator.loadRateHistory() },
            save: { _ = try await coordinator.saveRateHistory($0) }
        )
    }

    private func estimateSetupSheet(_ prompt: RateEstimatesPrompt) -> RateEstimatesSetupSheet {
        RateEstimatesSetupSheet(
            prompt: prompt,
            utilityName: coordinator.savingsTimeline?.estimates?.utilityName,
            actions: .live(coordinator)
        )
    }

    /// A swipe down is the same as Not now: the sheet clears the prompt for this run.
    private var billingDayPromptBinding: Binding<MobileSite?> {
        Binding(
            get: { model.billingDayPromptSite },
            set: { if $0 == nil { model.dismissBillingDayPrompt() } }
        )
    }

    private var siteHistoryDebug: SiteHistoryDebugActions? {
        #if DEBUG
            model.siteHistoryDebugActions
        #else
            nil
        #endif
    }

    /// A convenience switcher only: it is hidden when the sidebar is collapsed
    /// and on iPhone, so Settings stays the canonical place to change site.
    @ViewBuilder private var siteHeader: some View {
        if model.sites.count > 1 {
            Menu {
                ForEach(model.sites) { candidate in
                    Button { model.selectSite(candidate) } label: {
                        if candidate.id == site.id {
                            Label(candidate.name, systemImage: "checkmark")
                        } else {
                            Text(candidate.name)
                        }
                    }
                }
            } label: {
                siteHeaderLabel(showsChevron: true)
            }
            .accessibilityHint("Switch site")
        } else {
            siteHeaderLabel(showsChevron: false)
        }
    }

    private func siteHeaderLabel(showsChevron: Bool) -> some View {
        HStack(spacing: 8) {
            Text(site.name)
                .font(.headline)
                .foregroundStyle(.primary)
                .lineLimit(1)
            if showsChevron {
                Image(systemName: "chevron.up.chevron.down")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .accessibilityHidden(true)
            }
            Spacer(minLength: 0)
        }
        .padding(.vertical, 6)
        .contentShape(Rectangle())
    }
}

#if DEBUG
    /// The signed-in app for an account with several sites. Switching works: the
    /// Settings site row and ⌘K open the picker.
    @MainActor
    private struct MultiSitePreview: View {
        @StateObject private var model: PWUsageAppModel
        private let opensPicker: Bool

        init(tab: AppTab = .home, opensPicker: Bool = false) {
            _model = StateObject(wrappedValue: .preview(tab: tab))
            self.opensPicker = opensPicker
        }

        var body: some View {
            if let coordinator = model.coordinator,
               let site = model.sites.first(where: { $0.id == model.selectedSiteID }) {
                AppTabView(model: model, coordinator: coordinator, site: site)
                    .task {
                        coordinator.scenePhaseChanged(isActive: true)
                        coordinator.authenticationRestored()
                        if opensPicker { model.openSitePicker() }
                    }
            }
        }
    }

    #Preview("Multiple sites · iPhone Settings") {
        MultiSitePreview(tab: .settings)
    }

    #Preview("Multiple sites · iPhone picker") {
        MultiSitePreview(tab: .settings, opensPicker: true)
    }

    #Preview("Multiple sites · iPad Settings", traits: .landscapeLeft, .fixedLayout(width: 1180, height: 820)) {
        // A fixed layout alone can report a compact size class, so pin it to regular.
        MultiSitePreview(tab: .settings)
            .environment(\.horizontalSizeClass, .regular)
    }
#endif
