import UserNotifications

extension EvPlanStore: ChargeReminderStorage {}
extension EvChargeNotificationScheduler: ChargeReminderScheduling {}

typealias EvChargeReminders = ChargeReminderSession<EvPlanStore, EvChargeNotificationScheduler>

extension ChargeReminderSession where Store == EvPlanStore, Scheduler == EvChargeNotificationScheduler {
    convenience init() {
        self.init(scheduler: .shared, status: .notDetermined)
    }
}
