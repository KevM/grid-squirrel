import PWUsageCore
import SwiftUI

extension LoadTimingView {
    // Presentation only. Never use the previous reading to validate a charge or restore reminders.
    struct TimelineScope: Equatable {
        var job: String?
        var site: String?
        var account: String?
        var generation: Int
        var location: Int
    }

    struct TimelineSnapshot {
        let id = UUID()
        let baseline: EvTimelineModel.Ready
        let answer: SmartShiftAnswer
        var refreshed = false

        @MainActor
        func snapshot(scope: TimelineScope, now: Date, pending: Bool) -> EvTimelineModel.Ready? {
            let request = baseline.request
            guard !refreshed || pending, baseline.expiry > now, baseline.editor.isCurrent(),
                  scope == TimelineScope(job: request.plan.id, site: request.site, account: request.account,
                                         generation: request.generation, location: request.location) else {
                return nil
            }
            var snapshot = baseline
            snapshot.updatingTrips = true
            return snapshot
        }
    }

    struct TimelineTask: Equatable {
        let active: Bool
        let retry: Int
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
}

extension EvSimulationModel {
    func timelineAnswer(_ answer: SmartShiftAnswer, ready: EvTimelineModel.Ready?) -> SmartShiftAnswer {
        guard let ready else { return answer }
        let wire = display(ready)
        if let recovery {
            var original = answer
            original.adjustment = .init(title: "Showing recommendation", comparison: recovery)
            return original
        }
        let adjustment = wire == ready.wire ? nil : adjustment(from: ready.wire, to: wire)
        if let adjustment, wire.sessions.isEmpty {
            return SmartShiftAnswer(headline: "No home charge planned", menuLine: adjustment.title,
                                    adjustment: adjustment)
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
            return now <= arrival && arrival <= start
        }
        let trip = ready.editor.trips.first { $0.id == returned?.tripId }
        let cue = trip.map { "Plug in after \($0.displayTitle)" } ?? "Plug in when you’re home"
        let today = calendar.isDate(start, inSameDayAs: now)
        let day = today ? "Today" :
            start.formatted(Date.FormatStyle(timeZone: zone).weekday(.wide))
        let target = Int(session.toSocPct.rounded())
        let reason = session.needsChargingStop == true ? " Plan a charging stop along the way." : ""
        return SmartShiftAnswer(headline: cue, savings: adjustment == nil ? answer.savings : nil,
                                detail: "\(day) · \(session.interval(zone: zone)) to \(target)%.\(reason)",
                                menuLine: adjustment?.title ?? answer.menuLine, adjustment: adjustment)
    }

    private func adjustment(from baseline: EvTimeline, to wire: EvTimeline) -> SmartShiftAnswer.Adjustment? {
        let edits = state.edits
        guard let edit = edits.first else { return nil }
        guard edits.count == 1 else {
            return .init(title: "\(edits.count) charges changed", comparison: nil)
        }
        let title = edit.kind == "skip" ? "Charge skipped" : "Charge moved"
        guard let original = baseline.sessions.first(where: { $0.key == edit.sessionKey }),
              let start = EvTimeline.instant(original.charge.startAt),
              let zone = TimeZone(identifier: baseline.timeZone) else {
            return .init(title: title, comparison: nil)
        }
        let style = Date.FormatStyle(timeZone: zone).weekday(.abbreviated).hour().minute()
        let before = start.formatted(style)
        if let moved = wire.sessions.first(where: { $0.key == edit.sessionKey }),
           moved.key != wire.sessions.first?.key, let after = EvTimeline.instant(moved.charge.startAt) {
            return .init(title: title, comparison: "Later charge · \(before) → \(after.formatted(style))")
        }
        let comparison = edit.kind == "skip" ? "Recommended start · \(before)" : "Moved from \(before)"
        return .init(title: title, comparison: comparison)
    }
}
