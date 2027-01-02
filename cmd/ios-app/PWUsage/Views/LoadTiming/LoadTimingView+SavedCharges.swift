import PWUsageCore
import SwiftUI

extension LoadTimingView {
    struct ChargePlanTask: Equatable {
        let active: Bool
        let request: EvTimelineModel.Request?
        let issued: String?
    }

    func resumeCharges(_ ready: EvTimelineModel.Ready?) async {
        simulation.reset()
        guard isSelected, let ready, let scope = coordinator.solarScope,
              scope.accountScopeID == ready.request.account, scope.siteID == ready.request.site,
              let api = evCalendar.api as? any EvPreviewAPI else { return }
        let store = evCalendar.store
        simulation.persistChanges(store: store, scope: scope, now: coordinator.now) { [weak evCalendar] in
            Task { await evCalendar?.syncReminders() }
        }
        await simulation.resumeSavedCharges(ready, store: store, scope: scope, api: api, now: coordinator.now)
    }
}
