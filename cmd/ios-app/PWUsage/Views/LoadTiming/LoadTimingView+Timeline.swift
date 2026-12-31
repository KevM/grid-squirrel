import PWUsageCore
import SwiftUI

extension LoadTimingView {
    struct TimelineTask: Equatable {
        let active: Bool
        let request: EvTimelineModel.Request?
    }

    // Wait for the live forecast before presenting a saved headline that the timeline may replace.
    func waitingForTimelineForecast(_ pass: SmartShiftPass) -> Bool {
        guard case .waiting(.some) = coordinator.evForecastState else { return false }
        return pass.priced.plan != nil && !coordinator.requiresSignIn
            && coordinator.evCalendarAPI is any EvTimelineAPI && !coordinator.evForecastRefreshFailed
    }

    func timelineRequest(_ pass: SmartShiftPass) -> EvTimelineModel.Request? {
        guard coordinator.canRequestAccountData, coordinator.selectedSiteID == site.id,
              coordinator.evCalendarAPI is any EvTimelineAPI,
              !coordinator.awaitingLocationForecast, let plan = pass.priced.plan,
              let forecast = coordinator.loadedEvForecast, forecast.siteId == site.id,
              forecast.hasCalendars, forecast.hasStaleTripEstimates != true,
              forecastsBeforeEdit[plan.id] != forecast.generatedAt,
              forecast.vehicles.contains(plan) else { return nil }
        return .init(site: site.id, account: coordinator.accountScopeID, generation: coordinator.siteGeneration,
                     location: coordinator.evLocationRevision, forecast: forecast.generatedAt,
                     zone: forecast.timeZone, plan: plan, trips: coordinator.evTrips)
    }

    func loadTimeline(_ request: EvTimelineModel.Request?) async {
        guard let request, let api = coordinator.evCalendarAPI as? any EvTimelineAPI else {
            timeline.reset()
            return
        }
        let editor = timeline.retainedEditor(for: request) ?? EvTripsPresentation(
            coordinator: coordinator, siteID: site.id, jobID: request.plan.id, api: coordinator.evCalendarAPI).model
        while !Task.isCancelled, editor.isCurrent() {
            let expiry: Date
            if let ready = timeline.current(request, now: coordinator.now()) {
                expiry = ready.expiry
            } else {
                guard let loaded = await timeline.load(request, api: api, editor: editor,
                                                       now: coordinator.now, refresh: {
                                                           await coordinator.refreshAfterTripEdit()
                                                       }) else { return }
                expiry = loaded
            }
            let delay = max(1, expiry.timeIntervalSince(coordinator.now()))
            do { try await Task.sleep(for: .seconds(delay)) } catch { return }
            guard !Task.isCancelled, timeline.isLoaded(request) else { return }
            timeline.reset()
        }
    }

    func timelineAnswer(_ answer: SmartShiftAnswer, ready: EvTimelineModel.Ready?) -> SmartShiftAnswer {
        guard let ready else { return answer }
        let wire = simulation.display(ready)
        let changed = wire != ready.wire
        if changed, wire.sessions.isEmpty {
            return SmartShiftAnswer(headline: "Charge skipped", detail: "Temporary plan for this visit.")
        }
        guard let session = wire.sessions.first?.charge,
              let zone = TimeZone(identifier: wire.timeZone) else { return answer }
        guard let start = EvTimeline.instant(session.startAt),
              let now = EvTimeline.instant(wire.asOf) else { return answer }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let returned = wire.points.last { point in
            guard point.endpoint == .home, point.tripId != nil,
                  let arrival = point.endAt.flatMap(EvTimeline.instant) else { return false }
            return arrival <= start && start.timeIntervalSince(arrival) < 12 * 3600
        }
        let trip = ready.editor.trips.first { $0.id == returned?.tripId }
        let cue = trip.map { "Plug in after \($0.displayTitle)" } ?? "Plug in when you’re home"
        let day = calendar.isDate(start, inSameDayAs: now) ? "Today" :
            start.formatted(Date.FormatStyle(timeZone: zone).weekday(.wide))
        let interval = session.interval(zone: zone)
        let target = Int(session.toSocPct.rounded())
        let reason = session.needsChargingStop == true ? " Plan a charging stop along the way." : ""
        return SmartShiftAnswer(headline: cue, savings: changed ? nil : answer.savings,
                                detail: "\(day) · \(interval) to \(target)%.\(reason)",
                                menuLine: answer.menuLine)
    }
}
