import Foundation
import PWUsageCore

extension SmartShiftSimulation {
    func timelineAnswer(_ answer: SmartShiftAnswer, ready: Ready?) -> SmartShiftAnswer {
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
