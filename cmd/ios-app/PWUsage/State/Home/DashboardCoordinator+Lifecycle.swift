import Foundation
import PWUsageCore

extension DashboardCoordinator {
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
        batteryHoldModel.state.leave()
        stopTimer()
        if let currentPower = power.response {
            siteStore?.storePower(currentPower, at: power.lastSuccess ?? now())
        }
        siteStore?.persistSnapshot()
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
                await self?.evCalendar.syncReminders()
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
        if restoringAccess, solarAnalysis.usesServer {
            scheduler.schedule(.solarAnalysis) { [weak self] in
                await self?.solarAnalysis.refresh()
            }
        }
    }

    func authenticationRestored() {
        guard !canRequestAccountData || requiresTeslaReconnect else { return }
        if requiresSignIn { solarAnalysis.restore(scope: solarScope) }
        sessionVerified = true
        requiresSignIn = false
        siteStore?.selectWidgetSite(selectedSiteID)
        resumeAfterSiteCheck()
        today.cadence.reset()
        power.cadence.reset()
        bill.cadence.reset()
        tariffs.cadence.reset()
        if sceneIsActive { enterForeground(restoringAccess: true) }
    }

    func startTimer() {
        scheduler.startTimer(interval: timerInterval) { [weak self] in
            guard let self, isForeground, canRequestAccountData else { return false }
            await refreshDue()
            return true
        }
    }

    func stopTimer() {
        scheduler.stopTimer()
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
