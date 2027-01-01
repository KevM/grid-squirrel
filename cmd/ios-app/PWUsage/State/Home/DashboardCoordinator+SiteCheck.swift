extension DashboardCoordinator {
    /// Settle saved readings until authenticationRestored verifies the home again.
    func launchSiteCheckFailed() {
        guard !requiresSignIn else { return }
        if sessionVerified {
            // Foreground revalidation can fail while a previously authorized dashboard is polling.
            // Invalidate outstanding responses without clearing the permitted offline snapshot.
            sessionVerified = false
            isForeground = false
            batteryHold.suspend()
            stopTimer()
            siteGeneration += 1
            _ = beginForecastOperation()
            cancelInFlightRequests()
            cancelLayoutRevalidation()
            historySync?.cancel()
        }
        launchSiteCheckHasFailed = true
        settleOfflineReadings(at: now())
        refreshSettled = true
        // No bill and none coming: the screen says so rather than staying gray.
        if bill.response == nil { bill.isUnavailable = true }
        if solarForecastConnection == .checking { solarForecastConnection = .notConnected }
        evCalendar.forecast.failWaitingPlan()
    }

    /// A home switched to while the launch check is still failing is failed too, not left waiting.
    func reapplyLaunchSiteCheckFailure() {
        if launchSiteCheckHasFailed { launchSiteCheckFailed() }
    }

    /// The site check passed. After a failed launch check the page's lookups run again, solar and car forecast
    /// together; otherwise only a car forecast that was held back for the check is fetched.
    func resumeAfterSiteCheck() {
        guard launchSiteCheckHasFailed else { return evCalendar.resumeDeferredForecast() }
        launchSiteCheckHasFailed = false
        reconcileInterruptedCommand()
        evCalendar.forecast.awaitsSession = false
        if bill.response == nil { bill.isUnavailable = false }
        if solarForecastConnection == .notConnected { solarForecastConnection = .checking }
        Task { await loadTimingDetailAppeared(surface: nil) }
    }
}
