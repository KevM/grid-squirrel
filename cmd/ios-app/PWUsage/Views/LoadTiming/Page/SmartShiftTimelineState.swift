import Foundation
import PWUsageCore
import SwiftUI

struct SmartShiftTimelineState {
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

struct TimelineDayHeading: View {
    let section: TimelineDaySection
    let today: Bool
    let folded: Bool
    let floor: Double
    let updating: Bool
    @Environment(\.timeZone) private var zone

    var body: some View {
        let day = section.day
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(today ? "Today" : day.date.formatted(Date.FormatStyle(timeZone: zone).weekday(.wide)))
                Spacer()
                Text(day.end.map { "Ends at \(Int($0.rounded()))%" } ?? "End unknown")
                    .font(.caption).foregroundStyle(.secondary)
                    .hiddenWhileUpdating(updating)
                if !section.compact {
                    Image(systemName: folded ? "chevron.right" : "chevron.down").font(.caption)
                }
            }
            .font(.subheadline.bold())
            if section.compact, !section.rows.isEmpty {
                Text("Other driving").font(.caption).foregroundStyle(.secondary)
            }
            if folded, !section.compact, !updating {
                Text(summary(day)).font(.caption).foregroundStyle(.secondary)
                if let low = day.low, low <= floor + 5 {
                    Text("Low of \(Int(low.rounded()))%").font(.caption.bold()).gaugeMark(day.id + "-low", low)
                }
            }
            if day.needsStop, !updating {
                Label("Plan a charging stop before you leave.", systemImage: "exclamationmark.triangle")
                    .font(.callout)
            }
        }
    }

    private func summary(_ day: EvTimeline.OutlookDay) -> String {
        let count = day.events.count { $0.kind == .trip }
        let charges = day.events.count { $0.kind == .charge }
        let trips = count == 1 ? "1 trip" : "\(count) trips"
        let home = charges == 1 ? "1 charge" : "\(charges) charges"
        return trips + " · " + home
    }
}
