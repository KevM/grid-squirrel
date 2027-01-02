import Foundation
import PWUsageCore

/// One projection of the displayed plan and current editor. Stable trip keys
/// survive replacement of server IDs while a combined drive is recalculated.
struct TimelineOutlook {
    let days: [EvTimeline.OutlookDay]
    let sections: [TimelineDaySection]
    let needsLaterStop: Bool
    let showsEmptyMessage: Bool
    private let trips: [EvTripForecast]
    private let laterTrip: EvTripForecast?

    var keys: [String] { days.flatMap { $0.events.map(\.key) } }
    var expandable: Set<String> { Set(sections.filter { !$0.compact }.map(\.id)) }
    var hasMissingLocations: Bool { trips.contains { !$0.excluded && $0.skipReason == "location_not_found" } }

    var laterTripMessage: String? {
        guard let trip = laterTrip else { return nil }
        let date = EvCalendarDateFormatting.coveredThrough(trip.date, locale: .current) ?? trip.date
        return "This charge also helps with \(trip.displayTitle) on \(date)."
    }

    @MainActor
    init<Editor>(_ ready: SmartShiftTimelineModel<Editor>.Ready, simulation: SmartShiftSimulation<Editor>) {
        let wire = simulation.display(ready)
        let source = simulation.chosen == nil ? ready.days : wire.outlook ?? ready.days
        trips = ready.editor.trips
        days = EvTimeline.displayDays(source, joined: ready.joined, current: trips)
        let zone = TimeZone(identifier: wire.timeZone) ?? .gmt
        let moves = simulation.dragging ? simulation.moves : []
        sections = TimelineDaySection.visible(days) {
            ChargeRow.ordered($0, zone: zone, skipped: simulation.skippedPoints.values, moves: moves)
        }
        needsLaterStop = wire.needsChargingStop && !days.contains(where: \.needsStop)
        showsEmptyMessage = TimelineDaySection.hasNoDriving(days) && !simulation.dragging && !ready.updatingTrips
        if let id = wire.reasonTripId, !ready.days.contains(where: { $0.events.contains { $0.tripId == id } }) {
            laterTrip = ready.joined.first { $0.id == id }
        } else {
            laterTrip = nil
        }
    }

    func tripKey(for selection: String?) -> String? {
        guard let id = days.lazy.flatMap(\.events).first(where: { $0.key == selection })?.tripId else { return nil }
        return trips.first { $0.id == id }?.stableKey
    }

    func destination(for stableKey: String) -> (day: String, key: String)? {
        guard let trip = trips.first(where: { $0.stableKey == stableKey }) else { return nil }
        for day in days {
            if let point = day.events.first(where: { $0.tripId == trip.id }) { return (day.id, point.key) }
        }
        return nil
    }

    func shouldReveal(from old: String, to new: String) -> Bool {
        let groups = sections.flatMap { TimelineGroup.rows($0.rows, trips: trips) }
        return TimelineGroup.shouldReveal(from: old, to: new, in: groups)
    }
}

extension SmartShiftSimulation {
    func outlook(_ ready: Ready) -> TimelineOutlook { TimelineOutlook(ready, simulation: self) }

    func selectionChanged(to selection: String?, ready: Ready, now: Date) -> String? {
        if selection != nil || !undoing { cancel() }
        guard let point = display(ready).points.first(where: { $0.key == selection }) else { return nil }
        return adjustableKey(point, ready: ready, now: now)
    }

    func adjustableKey(_ point: EvTimeline.Point, ready: Ready, now: Date) -> String? {
        guard ready.wire.previewToken != nil, point.canAdjust(issuedAt: display(ready).asOf, now: now) else {
            return nil
        }
        return point.sessionKey
    }
}

struct TimelineSkipChoices {
    let skip: EvChargeOption?
    let later: (option: EvChargeOption, label: String)?

    init(key: String, wire: EvTimeline, options: [EvChargeOption]) {
        skip = options.first { $0.edit.kind == "skip" && $0.timeline != nil }
        if let next = wire.nextCharge(for: key, among: options), let charge = next.charge,
           let start = EvTimeline.instant(charge.startAt) {
            let zone = TimeZone(identifier: wire.timeZone) ?? .gmt
            let time = start.formatted(Date.FormatStyle(timeZone: zone).weekday(.abbreviated).hour().minute())
            later = (next, "Skip to \(time)")
        } else {
            later = nil
        }
    }
}
