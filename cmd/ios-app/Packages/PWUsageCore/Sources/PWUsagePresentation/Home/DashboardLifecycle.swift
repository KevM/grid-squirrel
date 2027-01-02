import Foundation

/// Scene visibility and account access are independent. Only an active,
/// verified home can run a foreground refresh.
@MainActor
protocol DashboardLifecycle: DashboardRefreshSession {
    var sceneIsActive: Bool { get set }
    var isForeground: Bool { get set }
    var leftForegroundAt: Date? { get set }
    var livePowerIsVisible: Bool { get }
    var usesServerAnalysis: Bool { get }
    var requiresTeslaReconnect: Bool { get }
    var requiresSignIn: Bool { get set }
    var sessionVerified: Bool { get set }
    var launchSiteCheckHasFailed: Bool { get set }

    func leaveBatteryScreen()
    func persistBackgroundReadings()
    func syncDashboardReminders() async
    func refreshServerAnalysis() async
    func restoreAnalysisScope()
    func selectWidgetHome()
    func suspendBatteryCommands()
    func endSiteRequests()
    func cancelSitePlanning()
    func settleOfflinePlanning()
    func resumeDeferredForecast()
    func resumeSiteCommands()
    func restartSitePlanning()
}

extension DashboardLifecycle {
    func scenePhaseChanged(isActive: Bool) {
        sceneIsActive = isActive
        guard isActive else {
            leaveForeground()
            return
        }
        guard canRequestAccountData, !isForeground else { return }
        enterForeground(restoringAccess: false)
    }

    private func leaveForeground() {
        if isForeground { leftForegroundAt = now() }
        isForeground = false
        leaveBatteryScreen()
        stopTimer()
        persistBackgroundReadings()
    }

    /// A scene activation checks permission changes and leads with visible live power.
    /// Restoring access instead restarts server analysis and resets endpoint cadence.
    private func enterForeground(restoringAccess: Bool) {
        isForeground = true
        refreshSettled = false
        holdStaleReadings(at: now(), seenUntil: restoringAccess ? nil : leftForegroundAt)
        startTimer()
        if !restoringAccess {
            scheduler.schedule(.reminders) { [weak self] in
                await self?.syncDashboardReminders()
            }
        }
        let generation = siteGeneration
        scheduler.startRaise { [self] in
            guard canStillRefresh(trigger: .scheduled, generation: generation) else { return }
            if !restoringAccess {
                await refreshPower(force: livePowerIsVisible)
                guard canStillRefresh(trigger: .scheduled, generation: generation) else { return }
            }
            await refreshAll(trigger: .scheduled, revalidatingHistory: true)
        }
        if restoringAccess, usesServerAnalysis {
            scheduler.schedule(.solarAnalysis) { [weak self] in
                await self?.refreshServerAnalysis()
            }
        }
    }

    func authenticationRestored() {
        guard !canRequestAccountData || requiresTeslaReconnect else { return }
        if requiresSignIn { restoreAnalysisScope() }
        sessionVerified = true
        requiresSignIn = false
        selectWidgetHome()
        resumeAfterSiteCheck()
        resetCadences()
        if sceneIsActive { enterForeground(restoringAccess: true) }
    }

    /// Settle saved readings until authenticationRestored verifies the home again.
    func launchSiteCheckFailed() {
        guard !requiresSignIn else { return }
        if sessionVerified {
            // Foreground revalidation can fail while a previously authorized dashboard is polling.
            // Invalidate outstanding responses without clearing the permitted offline snapshot.
            sessionVerified = false
            isForeground = false
            suspendBatteryCommands()
            stopTimer()
            endSiteRequests()
            cancelSitePlanning()
        }
        launchSiteCheckHasFailed = true
        settleOfflineReadings(at: now())
        refreshSettled = true
        // No bill and none coming: the screen says so rather than staying gray.
        if bill.response == nil { bill.isUnavailable = true }
        settleOfflinePlanning()
    }

    /// A home switched to while the launch check is still failing is failed too, not left waiting.
    func reapplyLaunchSiteCheckFailure() {
        if launchSiteCheckHasFailed { launchSiteCheckFailed() }
    }

    /// The site check passed. After a failed launch check the page's lookups run again, solar and car forecast
    /// together; otherwise only a car forecast that was held back for the check is fetched.
    func resumeAfterSiteCheck() {
        guard launchSiteCheckHasFailed else { return resumeDeferredForecast() }
        launchSiteCheckHasFailed = false
        resumeSiteCommands()
        if bill.response == nil { bill.isUnavailable = false }
        restartSitePlanning()
    }
}
