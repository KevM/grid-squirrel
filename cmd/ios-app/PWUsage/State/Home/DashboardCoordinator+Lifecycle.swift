import Foundation
import PWUsageCore

extension DashboardCoordinator: DashboardLifecycle {
    var usesServerAnalysis: Bool { solarAnalysis.usesServer }

    func leaveBatteryScreen() { batteryHoldModel.state.leave() }
    func syncDashboardReminders() async { await evCalendar.syncReminders() }
    func refreshServerAnalysis() async { await solarAnalysis.refresh() }
    func restoreAnalysisScope() { solarAnalysis.restore(scope: solarScope) }
    func selectWidgetHome() { siteStore?.selectWidgetSite(selectedSiteID) }

    func persistBackgroundReadings() {
        if let currentPower = power.response {
            siteStore?.storePower(currentPower, at: power.lastSuccess ?? now())
        }
        siteStore?.persistSnapshot()
    }

    /// Switching, suspension and sign-out all invalidate the current generation.
    /// Only the caller knows whether to keep the foreground timer and saved readings.
    func endSiteRequests() {
        siteGeneration += 1
        scheduler.reset()
        savingsFlowSync.cancel()
        solarAnalysis.cancelRefresh()
        historySync?.cancel()
    }

    func scheduleHistoryReadings(includeToday: Bool = true) {
        if includeToday {
            scheduler.schedule(.todayFlow) { [weak self] in
                await self?.refreshTodayFlowDay()
            }
        }
        scheduler.schedule(.usualUse) { [weak self] in
            await self?.refreshUsualDailyUse()
        }
    }

    func schedulePlanningRefresh() {
        scheduler.schedule(.planning) { [weak self] in
            guard let self, canRequestAccountData else { return }
            await loadTimingDetailAppeared(surface: nil)
        }
    }

    /// Invalidates all in-flight authenticated work before the app state is
    /// discarded: optional forecast work, plus any today, power, or bill request that is
    /// still on the wire. Without this a response that lands after sign-out
    /// repopulates a coordinator the user has already left.
    func authenticationInvalidated() {
        presentedSheet = nil
        siteStore?.selectWidgetSite(nil)
        sessionVerified = false
        isForeground = false
        stopTimer()
        endSiteRequests()
        refreshSettled = false
        batteryHoldModel.reset()
        evCalendar.signOut()
        launchSiteCheckHasFailed = false
        focusedEvVehicleJobID = nil
        today.response = nil
        today.isRestored = false
        livePowerNeedsConnection = false
        power.reset()
        bill.response = nil
        bill.isRestored = false
        tariffs.response = nil
        tariffs.isRestored = false
        requiresSignIn = true
        planningContexts?.reset()
        solar.reset(scope: nil, connection: .notConnected)
        savingsModel.reset()
        solarAnalysis.restore(scope: nil)
        savings = .notReady(.noTimeline)
        savingsTimeline = nil
        todayFlowDay = nil
        usualDailyUseKwh = nil
    }
}
