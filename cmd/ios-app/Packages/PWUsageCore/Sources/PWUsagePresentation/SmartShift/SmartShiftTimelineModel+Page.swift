import Foundation
import PWUsageCore

extension SmartShiftTimelineModel {
    struct ChargePlanTask: Equatable {
        let active: Bool
        let request: Request?
        let issued: String?
    }

    struct PageContext {
        let now: Date
        let scope: TimelineScope
        let jobs: JobsLoadState
        let hasJob: Bool
        let billUnavailable: Bool
        let canRequest: Bool
        let isSelected: Bool
        let awaitingLocation: Bool
        let awaitingForecast: Bool
    }

    struct PageHistory {
        let checked: ChargePlanTask?
        let edit: TimelineSnapshot?
        let previous: TimelineSnapshot?
    }

    /// Only the live result can start charge restoration. A retained timeline
    /// may still render its original answer while a replacement is loading.
    struct Page {
        let route: SmartShiftScreenRoute
        let ready: Ready?
        let timeline: Ready?
        let answer: SmartShiftAnswer?
        let check: ChargePlanTask
        let checking: Bool
        let settledCheck: ChargePlanTask?
        let expiresPlaceholder: Bool
        let finishedEdit: Bool
    }

    func resolvePage(_ context: PageContext, history: PageHistory, request: Request?,
                     content: SmartShiftPageContent?, simulation: SmartShiftSimulation<Editor>) -> Page {
        let now = context.now
        let ready = current(request, now: now)
        let check = ChargePlanTask(active: context.isSelected, request: request, issued: ready?.wire.asOf)
        let checking = context.isSelected && ready != nil && history.checked != check
        let waiting = checking || isPending(request, now: now) || context.awaitingForecast
        let transition = SmartShiftPageTransition(
            waiting: waiting, content: content, jobs: context.jobs, hasTimeline: ready != nil,
            canRequest: context.canRequest, isSelected: context.isSelected,
            awaitingLocation: context.awaitingLocation)
        let retained = transition.canRetain ? history.edit ?? history.previous : nil
        let snapshot = retained?.snapshot(scope: context.scope, now: now, pending: transition.refreshing)
        let editing = snapshot ?? editingSnapshot(request, now: now, checking: checking)
        let answer = snapshot == nil ? content?.answer.map { simulation.timelineAnswer($0, ready: editing ?? ready) }
            : retained?.answer
        let route = transition.route(
            hasJob: context.hasJob, hasSnapshot: snapshot != nil, editing: editing != nil,
            hasAnswer: answer != nil, billUnavailable: context.billUnavailable)
        return Page(route: route, ready: ready, timeline: editing ?? ready, answer: answer, check: check,
                    checking: checking, settledCheck: transition.refreshing || editing != nil ? nil : check,
                    expiresPlaceholder: !transition.refreshing && ready == nil && snapshot != nil
                        && history.edit == nil,
                    finishedEdit: history.edit?.refreshed == true && !waiting)
    }
}
