import Combine
import PWUsageCore
import SwiftUI

extension PWUsageAppModel {
    func refreshDashboard(trigger: DashboardCoordinator.RefreshTrigger = .userGesture) async {
        guard await verifyRefreshAccess() else { return }
        await coordinator?.refreshAll(trigger: trigger)
    }

    func selectSite(_ site: MobileSite) {
        guard selectedSiteID != site.id,
              let installed = sites.first(where: { $0.id == site.id }) else { return }
        selectedSiteID = site.id
        userDefaults.set(site.id, forKey: Self.selectedSiteDefaultsKey)
        coordinator?.selectSite(site.id)
        coordinator?.billingDay = installed.billingDay
        updateSiteHistory()
        warmSmartShift(siteID: site.id, includeCoordinator: false)
    }

    /// Prefetches Smart Shift jobs and planning data after sign-in or a site switch, so opening the
    /// Smart Shift tab doesn't start from scratch.
    func warmSmartShift(siteID: String, includeCoordinator: Bool = true) {
        guard sessionVerified else { return }
        let store = loadProfileStore(siteID: siteID)
        let targetCoordinator = includeCoordinator && selectedTab != .smartShift ? coordinator : nil
        Task {
            async let jobs: Void = store.refreshIfStale()
            if let targetCoordinator, targetCoordinator.selectedSiteID == siteID {
                await targetCoordinator.loadTimingDetailAppeared(surface: nil)
            }
            await jobs
        }
    }

    func loadProfileStore(siteID: String) -> LoadProfileStore {
        jobsStores.store(for: siteID)
    }

    /// Rebuilds every tab's stack for an external route, Settings' path included.
    func resetNavigation() {
        externalNavigationID = UUID()
        settingsPath = []
    }

    func selectTab(_ tab: AppTab) {
        selectedTab = tab
        userDefaults.set(tab.rawValue, forKey: Self.selectedTabDefaultsKey)
    }

    func openNavigationURL(_ url: URL) async {
        // The demo never navigates to a real site, whatever opened the app.
        // Dropping tab-level sheets ensures the root-level demo sheet can present.
        if isDemo {
            resetNavigation()
            presentDemoSheet()
            return
        }
        if url == DashboardLink.url {
            pendingNavigation = nil
            batteryHoldNavigationMessage = nil
            dismissCompetingPresentations()
            resetNavigation()
            selectTab(.home)
            return
        }
        if let target = SmartShiftLink.target(from: url) {
            await openSmartShift(target)
            return
        }
        guard url.scheme == NavigationScheme.current, url.host == "battery-hold" else { return }
        guard let siteID = BatteryHoldLink.siteID(from: url) else {
            pendingNavigation = nil
            dismissCompetingPresentations()
            batteryHoldNavigationMessage = "Choose a site in the Battery Saver control’s configuration, then try again."
            return
        }
        await openBatteryHold(siteID: siteID)
    }

    func openBatteryHold(siteID: String) async {
        pendingNavigation = .batteryHold(siteID)
        batteryHoldNavigationMessage = nil
        dismissCompetingPresentations()
        // Even a warm launch rechecks the current account's sites. A saved picker
        // entry and the dashboard cache are never evidence of current access.
        await reloadSitesAfterSignIn()
    }

    func openSmartShift(_ target: SmartShiftLinkTarget) async {
        pendingNavigation = .smartShift(target)
        batteryHoldNavigationMessage = nil
        dismissCompetingPresentations()
        if sessionVerified, !sites.isEmpty {
            resolvePendingNavigation()
        } else {
            await reloadSitesAfterSignIn()
        }
    }

    /// Shows the In Demo Mode sheet over whatever is presented.
    func presentDemoSheet() {
        dismissCompetingPresentations()
        isDemoSheetPresented = true
    }

    /// The loading overlay and the launcher alert both live on the root view, so
    /// anything already presented above it would hide them. An external launch
    /// closes those before it starts waiting on the network.
    func dismissCompetingPresentations() {
        isSitePickerPresented = false
        coordinator?.presentedSheet = nil
    }

    /// Dismissing the launcher alert abandons the request. Without this the
    /// pending site survives and hijacks the next successful site load.
    func cancelBatteryHoldNavigation() {
        if case .batteryHold = pendingNavigation { pendingNavigation = nil }
        batteryHoldNavigationMessage = nil
    }

    func resolvePendingNavigation() {
        guard let route = pendingNavigation else { return }
        pendingNavigation = nil
        switch route {
        case .batteryHold(let requestedID): showBatteryHold(requestedID)
        case .smartShift(let target):
            guard !sites.isEmpty else { return }
            showSmartShift(target)
        }
    }

    private func showBatteryHold(_ requestedID: String) {
        guard let site = sites.first(where: { $0.id == requestedID }) else {
            batteryHoldNavigationMessage = "This control’s site is no longer available to this account. "
                + "Choose an available site in the control’s configuration."
            return
        }
        selectSite(site)
        // Rebuild only for an external route: this drops the old navigation path
        // and every dashboard/detail modal before the new host opens the sheet.
        resetNavigation()
        selectedTab = .smartShift
        coordinator?.isBatteryHoldSheetPresented = true
    }

    private func showSmartShift(_ target: SmartShiftLinkTarget) {
        if let siteID = target.siteID {
            guard let site = sites.first(where: { $0.id == siteID }) else { return }
            selectSite(site)
        }
        resetNavigation()
        selectTab(.smartShift)
        coordinator?.focusedEvVehicleJobID = target.jobID
    }
}
