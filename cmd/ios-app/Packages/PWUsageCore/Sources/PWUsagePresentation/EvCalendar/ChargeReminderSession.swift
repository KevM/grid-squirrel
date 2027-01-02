import Foundation
import Observation
import OSLog
import PWUsageCore

@MainActor
protocol ChargeReminderScheduling: AnyObject {
    associatedtype Permission
    func requestAuthorization() async -> Permission
    func authorizationStatus() async -> Permission
    func sync(siteID: String, forecast: EvCalendarForecast, now: Date,
              savedSessions: [String: [EvPlannedChargeSession]]) async -> Permission
    func beginClearingPendingNotifications(for siteID: String) -> Task<Void, Never>
    func beginClearingNotifications() -> Task<Void, Never>
}

protocol ChargeReminderStorage: EvCalendarPlanStorage {
    func reminderSessions(for scope: SolarForecastSiteScope, forecast: EvCalendarForecast,
                          now: Date) throws -> [String: [EvPlannedChargeSession]]
}

/// Permission is device-wide. Only reconcile a verified forecast for the selected home.
@MainActor
@Observable
final class ChargeReminderSession<Store: ChargeReminderStorage, Scheduler: ChargeReminderScheduling>:
    EvCalendarReminders {
    private(set) var status: Scheduler.Permission
    var scheduler: Scheduler? {
        didSet { revision += 1 }
    }

    @ObservationIgnored private var revision = 0

    init(scheduler: Scheduler, status: Scheduler.Permission) {
        self.scheduler = scheduler
        self.status = status
    }

    func enable() async {
        guard let scheduler else { return }
        revision += 1
        let token = revision
        let answer = await scheduler.requestAuthorization()
        if token == revision { status = answer }
    }

    func sync(
        siteID: String, state: EvForecastState, scope: SolarForecastSiteScope?, store: Store, now: Date
    ) async {
        guard let scheduler else { return }
        revision += 1
        let token = revision
        let answer: Scheduler.Permission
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
