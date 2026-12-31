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
        await simulation.resumeSavedCharges(ready, store: store, scope: scope, api: api, now: coordinator.now)
    }
}

extension EvSimulationModel {
    func resumeSavedCharges(_ ready: EvTimelineModel.Ready, store: EvPlanStore, scope: SolarForecastSiteScope,
                            api: any EvPreviewAPI, now: () -> Date) async {
        let job = ready.request.plan.id
        do {
            guard let saved = try store.choices(for: scope)[job] else { return }
            try await resume(saved, ready: ready, api: api, now: now)
        } catch EvSimulationModel.SaveError.unavailable {
            guard !Task.isCancelled, ready.editor.isCurrent() else { return }
            restoreRecommendation(ready)
            message = "Your saved times no longer fit. Showing the recommendation."
        } catch {
            guard !Task.isCancelled, ready.editor.isCurrent(), ready.expiry > now() else { return }
            recovery = "Couldn’t check your saved plan."
        }
    }
}
