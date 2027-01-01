import Foundation
import Observation
import OSLog
import PWUsageCore
import UserNotifications

/// Permission is device-wide. Only reconcile a verified forecast for the selected home.
@MainActor
@Observable
final class EvChargeReminders {
    private(set) var status: UNAuthorizationStatus = .notDetermined
    var scheduler: EvChargeNotificationScheduler? = .shared {
        didSet { revision += 1 }
    }

    @ObservationIgnored private var revision = 0

    func enable() async {
        guard let scheduler else { return }
        revision += 1
        let token = revision
        let answer = await scheduler.requestAuthorization()
        if token == revision { status = answer }
    }

    func sync(
        siteID: String, state: EvForecastState, scope: SolarForecastSiteScope?, store: EvPlanStore, now: Date
    ) async {
        guard let scheduler else { return }
        revision += 1
        let token = revision
        let answer: UNAuthorizationStatus
        if case let .loaded(forecast) = state, forecast.siteId == siteID {
            let sessions: [String: [EvPlannedChargeSession]]
            do {
                sessions = try scope.map { try store.reminderSessions(for: $0, forecast: forecast, now: now) } ?? [:]
            } catch {
                Logger(subsystem: "fm.rodeo.pwusage", category: "ev-plan")
                    .error("Could not read charge choices. Keeping pending reminders.")
                return
            }
            answer = await scheduler.sync(siteID: siteID, forecast: forecast, now: now, savedSessions: sessions)
        } else {
            answer = await scheduler.authorizationStatus()
        }
        if token == revision { status = answer }
    }

    /// Queue cleanup immediately, before a replacement forecast can schedule its reminders.
    @discardableResult
    func clearPending(for siteID: String) -> Task<Void, Never>? {
        scheduler?.beginClearingPendingNotifications(for: siteID)
    }

    func signOut() {
        revision += 1
        _ = scheduler?.beginClearingNotifications()
    }
}
