import PWUsageCore
import SwiftUI

struct SmartShiftTimeline: View {
    let ready: EvTimelineModel.Ready
    let stops: EvMapStops?
    let reveal: (String) -> Void
    let openTrips: (String?) -> Void
    var openWeek: (String?) -> Void = { _ in }
    var returning: Binding<String?> = .constant(nil)
    @State private var state = SmartShiftTimelineState()
    @Environment(\.dynamicTypeSize) private var typeSize

    private var wire: EvTimeline { ready.wire }
    private var editor: EvTripsModel { ready.editor }
    private var keys: [String] { ready.days.flatMap { $0.events.map(\.key) } }
    private var zone: TimeZone { TimeZone(identifier: wire.timeZone) ?? .gmt }
    private var width: CGFloat { typeSize.isAccessibilitySize ? 30 : 54 }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            heading
            if wire.needsChargingStop, !ready.days.contains(where: \.needsStop) {
                Label("A later drive needs a charging stop.", systemImage: "exclamationmark.triangle")
                    .font(.callout)
            }
            if let title = editor.undoTitle {
                Button("Undo change to " + title) { editor.undoChange() }
                    .font(.callout).frame(minHeight: 44)
            }
            if let error = editor.mutationError {
                Text(error).font(.callout).foregroundStyle(.secondary)
            }
            if editor.isWriting {
                ProgressView("Updating trips…")
            } else {
                track
            }
            footer
        }
        .environment(\.timeZone, zone)
        .onChange(of: state.selected) { old, new in
            if let old, let new, let first = keys.firstIndex(of: old), let next = keys.firstIndex(of: new),
               first < next { reveal(new) }
        }
        .task(id: returning.wrappedValue) {
            guard let key = returning.wrappedValue else { return }
            defer { returning.wrappedValue = nil }
            guard let trip = editor.trips.first(where: { $0.stableKey == key }),
                  let day = ready.days.first(where: { $0.events.contains { $0.tripId == trip.id } }),
                  let point = day.events.first(where: { $0.tripId == trip.id }) else { return }
            state.restore(day: day.id, key: point.key)
            await Task.yield()
            reveal(point.key)
        }
        .onChange(of: keys) { _, values in state.reconcile(keys: values) }
    }

    private var track: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Now · \(Int(wire.currentPct.rounded()))%")
                .font(.subheadline.bold())
                .gaugeMark("now", wire.currentPct)
            ForEach(ready.days) { day in
                section(day)
            }
        }
        .padding(.leading, width + 10)
        .backgroundPreferenceValue(GaugeMarks.self) { marks in
            SmartShiftGauge(marks: marks, floor: wire.floorPct, selected: state.selected)
                .frame(width: width).frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private var heading: some View {
        HStack {
            Text("Battery outlook").font(.headline)
            Spacer()
            Button { openWeek(nil) } label: {
                Image(systemName: "map").frame(minWidth: 44, minHeight: 44)
            }
            .accessibilityLabel("Show week map")
            let collapse = state.folded.count != ready.days.count
            Button(collapse ? "Collapse all" : "Expand all") {
                state.selected = nil
                state.folded = collapse ? Set(ready.days.map(\.id)) : []
            }
            .font(.subheadline).frame(minHeight: 44)
        }
    }

    @ViewBuilder private var footer: some View {
        if let id = wire.reasonTripId, let trip = editor.trips.first(where: { $0.id == id }),
           !wire.points.contains(where: { $0.tripId == id && keys.contains($0.key) }) {
            let date = EvCalendarDateFormatting.coveredThrough(trip.date, locale: .current) ?? trip.date
            Text("This charge also helps with \(trip.displayTitle) on \(date).")
                .font(.callout)
        }
        if editor.trips.contains(where: { !$0.excluded && $0.skipReason == "location_not_found" }) {
            Text("Some trips are missing a location and aren’t included.").font(.callout).foregroundStyle(.secondary)
        }
        Button { openTrips(nil) } label: {
            Label("All Trips", systemImage: "map").frame(maxWidth: .infinity, minHeight: 44)
        }
    }

    @ViewBuilder
    private func section(_ day: EvTimeline.OutlookDay) -> some View {
        let folded = state.folded.contains(day.id)
        Button { state.fold(day.id, keys: day.events.map(\.key)) } label: {
            VStack(alignment: .leading, spacing: 4) {
                HStack {
                    Text(day.id == ready.days.first?.id ? "Today" : day.date.formatted(
                        Date.FormatStyle(timeZone: zone).weekday(.wide)))
                    Spacer()
                    Text(day.end.map { "Ends at \(Int($0.rounded()))%" } ?? "End unknown")
                        .font(.caption).foregroundStyle(.secondary)
                    Image(systemName: folded ? "chevron.right" : "chevron.down").font(.caption)
                }
                .font(.subheadline.bold())
                if folded {
                    Text(summary(day)).font(.caption).foregroundStyle(.secondary)
                    if let low = day.low, low <= wire.floorPct + 5 {
                        Text("Low of \(Int(low.rounded()))%").font(.caption.bold()).gaugeMark(day.id + "-low", low)
                    }
                }
                if day.needsStop {
                    Label("Plan a charging stop before you leave.", systemImage: "exclamationmark.triangle")
                        .font(.callout)
                }
            }
            .frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        if folded || day.events.isEmpty {
            Color.clear.frame(height: 1).gaugeMark(day.id, day.end)
        } else {
            ForEach(day.events, id: \.key) { point in
                event(point).id(point.key)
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

    @ViewBuilder
    private func event(_ point: EvTimeline.Point) -> some View {
        let expanded = state.selected == point.key
        let toggle = { state.select(point.key) }
        let level = TimelineLevel(point: point, minimum: wire.floorPct)
        switch point.kind {
        case .trip:
            if let trip = editor.trips.first(where: { $0.id == point.tripId }) {
                SmartShiftTripCard(trip: trip, editor: editor, point: point, level: level,
                                   expanded: expanded, stop: stops?.stops.first { $0.id == trip.stableKey },
                                   toggle: toggle, openMap: { openWeek(trip.stableKey) })
            }
        case .charge:
            if let charge = wire.sessions.first(where: { $0.key == point.sessionKey })?.charge {
                TimelineChargeCard(charge: charge, point: point, level: level, currency: wire.currencyCode,
                                   expanded: expanded, toggle: toggle)
            }
        case .other:
            VStack(alignment: .leading, spacing: 3) {
                Text("Other driving").font(.subheadline)
                level
            }
            .gaugeMark(point.key, point.afterPct)
        }
    }
}

struct TimelineLevel: View {
    let point: EvTimeline.Point
    let minimum: Double

    var body: some View {
        if let after = point.afterPct, let before = point.beforePct {
            let delta = Int((after - before).rounded())
            let change = delta > 0 ? "+\(delta)" : "\(delta)"
            let label = after < minimum ? " · Below minimum" : after <= minimum + 5 ? " · Near minimum" : ""
            Text("\(Int(after.rounded()))%  \(change)\(label)")
                .font(.caption.weight(.semibold)).monospacedDigit()
                .accessibilityLabel("\(Int(after.rounded())) percent, \(change) percentage points\(label)")
        } else {
            Text("Battery unknown").font(.caption).foregroundStyle(.secondary)
        }
    }
}
