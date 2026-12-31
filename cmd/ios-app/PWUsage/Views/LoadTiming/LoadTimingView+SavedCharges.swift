import PWUsageCore
import SwiftUI

extension LoadTimingView {
    struct ChargePlanTask: Equatable {
        let active: Bool
        let request: EvTimelineModel.Request?
        let issued: String?
    }

    func saveCharges(_ ready: EvTimelineModel.Ready?, restore: Bool) {
        guard let ready, let scope = coordinator.solarScope,
              timeline.current(ready.request, now: coordinator.now())?.wire == ready.wire else {
            simulation.saveError = "The plan changed. Check the latest times and try again."
            return
        }
        do {
            try simulation.save(ready, store: coordinator.evPlanStore, scope: scope,
                                now: coordinator.now(), restore: restore)
            Task { await coordinator.syncEvNotificationsIfNeeded() }
        } catch {
            simulation.saveError = "Couldn’t update your charging plan. Try again."
        }
    }

    func resumeCharges(_ ready: EvTimelineModel.Ready?) async {
        simulation.reset()
        guard isSelected, let ready, let scope = coordinator.solarScope,
              scope.accountScopeID == ready.request.account, scope.siteID == ready.request.site,
              let api = coordinator.evCalendarAPI as? any EvPreviewAPI else { return }
        let store = coordinator.evPlanStore
        let job = ready.request.plan.id
        do {
            guard let saved = try store.choices(for: scope)[job] else { return }
            try await simulation.resume(saved, ready: ready, api: api, now: coordinator.now)
            if simulation.chosen?.sessions.map(\.charge) != saved.sessions {
                saveCharges(ready, restore: false)
            }
        } catch EvSimulationModel.SaveError.unavailable {
            guard !Task.isCancelled, ready.editor.isCurrent() else { return }
            saveCharges(ready, restore: true)
            simulation.message = "Your saved times no longer fit. Showing the recommendation."
        } catch {
            guard !Task.isCancelled, ready.editor.isCurrent(), ready.expiry > coordinator.now() else { return }
            simulation.recovery = "Couldn’t check your saved plan. Your saved reminders haven’t changed."
        }
    }
}
