import UserNotifications

extension DashboardCoordinator {
    var evChargeNotificationScheduler: EvChargeNotificationScheduler? {
        get { evForecast.reminders.scheduler }
        set { evForecast.reminders.scheduler = newValue }
    }

    var evNotificationStatus: UNAuthorizationStatus { evForecast.reminders.status }

    func syncEvNotificationsIfNeeded() async {
        await evForecast.reminders.sync(
            siteID: selectedSiteID, state: evForecastState, scope: solarScope, store: evPlanStore, now: now())
    }

    func enableEvChargeNotifications() async {
        await evForecast.reminders.enable()
        await syncEvNotificationsIfNeeded()
    }
}
