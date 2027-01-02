extension DashboardCoordinator {
    func suspendBatteryCommands() { batteryHoldModel.state.suspend() }

    func cancelSitePlanning() {
        solar.invalidate()
        planningContexts?.cancelRequests()
    }

    func settleOfflinePlanning() {
        if solar.connection == .checking { solar.connection = .notConnected }
        evCalendar.forecast.failWaitingPlan()
    }

    func resumeDeferredForecast() { evCalendar.resumeDeferredForecast() }

    func resumeSiteCommands() {
        batteryHoldModel.reconcileInterruptedCommand()
        evCalendar.forecast.awaitsSession = false
    }

    func restartSitePlanning() {
        if solar.connection == .notConnected { solar.connection = .checking }
        schedulePlanningRefresh()
    }
}
