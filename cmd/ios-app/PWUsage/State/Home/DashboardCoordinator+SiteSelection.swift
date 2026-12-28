import Foundation

extension DashboardCoordinator {
    func selectSite(_ siteID: String) {
        guard siteID != selectedSiteID else { return }
        presentedSheet = nil
        selectedSiteID = siteID
        siteGeneration += 1
        awaitingLocationForecast = false
        forecastGeneration += 1
        cancelInFlightRequests()
        historySync?.cancel()
        refreshSettled = false
        batteryHold = BatteryHoldState()
        evCalendarError = nil
        evCalendarLastLoadedAt = nil
        focusedEvVehicleJobID = nil
        livePowerNeedsConnection = false
        requiresTeslaReconnect = false
        requiresTeslaCommandReauthorization = false
        today.reset()
        power.reset()
        bill.reset()
        tariffs.reset()
        savingsTimeline = nil
        todayFlowDay = nil
        usualDailyUseKwh = nil
        if let site = siteStore?.snapshot.sites.first(where: { $0.id == siteID }) {
            billingDay = site.billingDay
        }
        restoreCachedReadings()
        // Checking, not "not connected": the new site's setup is read next, and
        // until then the card waits rather than showing a forecast-free answer.
        resetForecastEnhancement(state: .basic, connection: .checking)
        clearSolarLayoutState()
        reapplyLaunchSiteCheckFailure()
        historyEnabled = true
        layoutInvalidated = false
        // The pattern belongs to the old site; connecting or disconnecting
        // Solcast leaves it in place.
        householdPattern = nil
        forecastLoadSettled = false
        savingsModel.reset()
        savings = .notReady(.noTimeline)
        // Last, so the resets above publish the old site's data while the widget still shows it.
        if canRequestAccountData { siteStore?.selectWidgetSite(siteID) }
        Task { await refreshTodayFlowDay(); await refreshUsualDailyUse() }
        guard isForeground, canRequestAccountData else { return }
        startRaiseRefresh { [self] in await refreshDue() }
        // The destination view isn't re-inserted on a site switch, so re-run the enhancement or it stays basic.
        Task { await loadTimingDetailAppeared(surface: nil) }
    }
}
