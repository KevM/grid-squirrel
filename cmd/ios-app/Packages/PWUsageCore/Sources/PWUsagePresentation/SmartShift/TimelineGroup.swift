import Foundation
import PWUsageCore

enum ChargeRow: Identifiable {
    case event(EvTimeline.Point)
    case skipped(EvTimeline.Point)
    case move(EvChargeOption)

    var id: String {
        switch self {
        case .event(let point), .skipped(let point): point.key
        case .move(let option): option.id
        }
    }

    var settledAt: String {
        if case .event(let point) = self, point.kind == .charge { return point.endAt ?? start }
        return start
    }

    static func ordered(_ day: EvTimeline.OutlookDay, zone: TimeZone,
                        skipped: some Sequence<EvTimeline.Point>, moves: [EvChargeOption]) -> [ChargeRow] {
        var rows = day.events.map(ChargeRow.event)
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        for point in skipped {
            if let start = EvTimeline.instant(point.startAt), calendar.isDate(day.date, inSameDayAs: start) {
                rows.append(.skipped(point))
            }
        }
        for option in moves {
            guard let time = option.charge?.startAt, let start = EvTimeline.instant(time) else { continue }
            if calendar.isDate(day.date, inSameDayAs: start) { rows.append(.move(option)) }
        }
        // A daily allowance may settle during an overnight charge. Draw its
        // intermediate level before the final charge level, on the same day.
        return rows.sorted { $0.settledAt < $1.settledAt }
    }

    var start: String {
        switch self {
        case .event(let point), .skipped(let point): point.startAt
        case .move(let option): option.charge?.startAt ?? ""
        }
    }
}

/// A non-trip row always breaks a group, including temporary charge targets.
struct TimelineGroup: Identifiable {
    let first: ChargeRow
    var rest: [EvTimeline.Point] = []
    var id: String { first.id }

    private func contains(_ key: String) -> Bool {
        id == key || rest.contains { $0.key == key }
    }

    /// Only a different card collapsing above the new selection can displace its header.
    static func shouldReveal(from old: String, to new: String, in groups: [Self]) -> Bool {
        guard let first = groups.firstIndex(where: { $0.contains(old) }),
              let next = groups.firstIndex(where: { $0.contains(new) }) else { return false }
        return first < next
    }

    static func rows(_ rows: [ChargeRow], trips: [EvTripForecast]) -> [Self] {
        var result: [Self] = []
        var previous: Int?
        for row in rows {
            guard case let .event(point) = row, let id = point.tripId,
                  let trip = trips.first(where: { $0.id == id }) else {
                result.append(Self(first: row))
                previous = nil
                continue
            }
            let chain = TimelineTripChain(trip: trip, ordered: trips)
            if chain.index > 0, chain.trips[chain.index - 1].id == previous {
                result[result.count - 1].rest.append(point)
            } else {
                result.append(Self(first: row))
            }
            previous = id
        }
        return result
    }
}
