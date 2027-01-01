extension DashboardCoordinator {
    /// Handles the retained Smart Shift tab's foreground callback.
    func loadTimingDetailForegrounded(isSelected: Bool) async {
        guard isSelected else {
            solar.disappeared(.smartShift)
            return
        }
        await loadTimingDetailAppeared()
    }

    /// Billing needs a measured snapshot even when solar forecasting is not configured.
    /// The shared planning path reuses context and solar caches without fetching live Tesla data.
    func billOutlookAppeared(markVisible: Bool = true) async {
        guard !Task.isCancelled else { return }
        if markVisible { solar.appeared(.bill) }
        await refreshBill(trigger: .screenAppearance)
        guard !Task.isCancelled else { return }
        await loadTimingDetailAppeared(surface: nil)
    }

    /// This path refreshes bill/context data but never live data.
    func loadTimingDetailAppeared(manual: Bool = false, surface: SolarForecastSurface? = .smartShift) async {
        guard canRequestAccountData, !Task.isCancelled else {
            // Before the site check has passed nothing can be asked; the forecast follows once it does.
            if !requiresSignIn { evCalendar.forecast.awaitsSession = true }
            return
        }
        if let surface { solar.appeared(surface) }
        async let evRefresh: Bool = evCalendar.refreshForecast(forceSync: manual)
        await loadSolarPlanningDetail(manual: manual)
        _ = await evRefresh
    }

    /// Keep the recorded bill visible while checking for new history.
    func billOutlookRefreshed() async {
        async let fullRefresh: Void = refreshAll(trigger: .userGesture, showingBillEarly: true)
        await loadTimingDetailAppeared(surface: nil)
        await fullRefresh
    }

    /// Pull to refresh on the Load timing screen. This is the only place a person
    /// can ask for a new forecast, so it must genuinely do that rather than
    /// refreshing bill data alone. The forecast does not wait for the history
    /// import, which can take many seconds and would be cancelled along with it.
    func loadTimingDetailRefreshed() async {
        guard canRequestAccountData else { return }
        solar.invalidateLayout()
        async let fullRefresh: Void = refreshAll(trigger: .userGesture, showingBillEarly: true)
        await loadTimingDetailAppeared(manual: true, surface: nil)
        await fullRefresh
    }
}
