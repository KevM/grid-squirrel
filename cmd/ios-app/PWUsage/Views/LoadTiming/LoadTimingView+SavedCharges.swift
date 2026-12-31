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
              let api = coordinator.evCalendarAPI as? any EvPreviewAPI else { return }
        let store = coordinator.evPlanStore
        simulation.persistChanges(store: store, scope: scope, now: coordinator.now) { [weak coordinator] in
            Task { await coordinator?.syncEvNotificationsIfNeeded() }
        }
        let job = ready.request.plan.id
        do {
            guard let saved = try store.choices(for: scope)[job] else { return }
            try await simulation.resume(saved, ready: ready, api: api, now: coordinator.now)
        } catch EvSimulationModel.SaveError.unavailable {
            guard !Task.isCancelled, ready.editor.isCurrent() else { return }
            simulation.restoreRecommendation(ready)
            simulation.message = "Your saved times no longer fit. Showing the recommendation."
        } catch {
            guard !Task.isCancelled, ready.editor.isCurrent(), ready.expiry > coordinator.now() else { return }
            simulation.recovery = "Couldn’t check your saved plan. Your saved reminders haven’t changed."
        }
    }
}
