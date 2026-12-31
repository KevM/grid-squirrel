import Foundation
import OSLog
import PWUsageCore

extension DashboardCoordinator {
    func syncEvNotificationsIfNeeded() async {
        guard let scheduler = evChargeNotificationScheduler else { return }
        let siteID = selectedSiteID
        guard let forecast = loadedEvForecast, forecast.siteId == siteID else {
            evNotificationStatus = await scheduler.authorizationStatus()
            return
        }
        let date = now()
        let sessions: [String: [EvPlannedChargeSession]]?
        do {
            sessions = try solarScope.map { try evPlanStore.reminderSessions(for: $0, forecast: forecast, now: date) }
        } catch {
            Logger(subsystem: "fm.rodeo.pwusage", category: "ev-plan")
                .error("Could not read charge choices. Keeping pending reminders.")
            return
        }
        evNotificationStatus = await scheduler.sync(siteID: siteID, forecast: forecast, now: date,
                                                    savedSessions: sessions ?? [:])
    }

    func enableEvChargeNotifications() async {
        guard let scheduler = evChargeNotificationScheduler else { return }
        let status = await scheduler.requestAuthorization()
        evNotificationStatus = status
        await syncEvNotificationsIfNeeded()
    }
}
