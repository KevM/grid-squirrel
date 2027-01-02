import PWUsageCore
import SwiftUI

extension LoadTimingView {
    typealias TimelineSnapshot = EvTimelineModel.TimelineSnapshot
    typealias TimelineScope = EvTimelineModel.TimelineScope

    struct TimelineTask: Equatable {
        let active: Bool
        let retry: Int
        let request: EvTimelineModel.Request?
    }

    // Wait for the live forecast before presenting a saved headline that the timeline may replace.
    func waitingForTimelineForecast(_ pass: SmartShiftPass) -> Bool {
        guard case .waiting(.some) = evCalendar.forecast.state else { return false }
        return pass.priced.plan != nil && !coordinator.requiresSignIn
            && evCalendar.api is any EvTimelineAPI && !evCalendar.forecast.refreshFailed
    }

    func timelineRequest(_ pass: SmartShiftPass) -> EvTimelineModel.Request? {
        guard coordinator.canRequestAccountData, coordinator.selectedSiteID == site.id,
              evCalendar.api is any EvTimelineAPI, !evCalendar.awaitingLocationForecast else { return nil }
        let scope = TimelineScope(job: pass.priced.plan?.id, site: site.id, account: coordinator.accountScopeID,
                                  generation: coordinator.siteGeneration, location: evCalendar.locationRevision)
        return .live(scope: scope, forecast: evCalendar.forecast.live, plan: pass.priced.plan,
                     beforeEdit: forecastsBeforeEdit, trips: evCalendar.trips)
    }

    func loadTimeline(_ request: EvTimelineModel.Request?) async {
        guard let request, let api = evCalendar.api as? any EvTimelineAPI else {
            timeline.reset()
            return
        }
        let editor = timeline.retainedEditor(for: request) ?? EvTripsPresentation(
            calendar: evCalendar, siteID: site.id, jobID: request.plan.id, api: evCalendar.api).model
        await timeline.watch(request, api: api, editor: editor, now: coordinator.now) {
            await evCalendar.refreshAfterTripEdit()
        }
    }
}
