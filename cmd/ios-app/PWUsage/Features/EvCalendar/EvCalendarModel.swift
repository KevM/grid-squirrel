import Foundation

extension EvPlanStore: EvCalendarPlanStorage {}
extension EvChargeReminders: EvCalendarReminders {}

typealias EvCalendarModel = EvCalendarSession<EvChargeReminders>

extension EvCalendarSession where Reminders == EvChargeReminders {
    convenience init(siteID: String, accountScopeID: String?, generation: Int, api: (any EvCalendarAPI)?,
                     now: @escaping () -> Date, hasAccess: @escaping @MainActor () -> Bool) {
        self.init(siteID: siteID, accountScopeID: accountScopeID, generation: generation, api: api,
                  store: EvPlanStore.shared, reminders: EvChargeReminders(), now: now, hasAccess: hasAccess)
    }
}
