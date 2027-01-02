import Foundation
import PWUsageCore

struct SmartShiftTimelineState {
    static func offersRetry(hasCalendars: Bool?) -> Bool {
        hasCalendars != false
    }

    var selected: String?
    var folded: Set<String> = []

    mutating func restore(day: String, key: String) {
        folded.remove(day)
        selected = key
    }

    mutating func select(_ key: String) { selected = selected == key ? nil : key }

    mutating func fold(_ day: String, keys: [String]) {
        if folded.remove(day) == nil {
            folded.insert(day)
            if let selected, keys.contains(selected) { self.selected = nil }
        }
    }

    mutating func reconcile(keys: [String]) {
        if let selected, !keys.contains(selected) { self.selected = nil }
    }
}

/// A presentation-only filter. The planner, day map and charge controls retain the entire outlook.
struct TimelineDaySection: Identifiable {
    let day: EvTimeline.OutlookDay
    let rows: [ChargeRow]
    let compact: Bool
    var id: String { day.id }

    static func hasNoDriving(_ days: [EvTimeline.OutlookDay]) -> Bool {
        !days.isEmpty && days.allSatisfy { day in
            !day.needsStop && day.events.allSatisfy { $0.kind == .charge }
        }
    }

    var summary: String {
        let count = day.events.count { $0.kind == .trip }
        let charges = day.events.count { $0.kind == .charge }
        let trips = count == 1 ? "1 trip" : "\(count) trips"
        let home = charges == 1 ? "1 charge" : "\(charges) charges"
        return trips + " · " + home
    }

    static func visible(_ days: [EvTimeline.OutlookDay], rows: (EvTimeline.OutlookDay) -> [ChargeRow]) -> [Self] {
        var previous: Double?
        return days.compactMap { day in
            defer { previous = day.end }
            let items = rows(day)
            let compact = items.allSatisfy { row in
                if case .event(let point) = row { return point.kind == .other }
                return false
            }
            guard day.id == days.first?.id || !items.isEmpty || day.needsStop || day.end != previous else {
                return nil
            }
            return Self(day: day, rows: items, compact: compact)
        }
    }
}
