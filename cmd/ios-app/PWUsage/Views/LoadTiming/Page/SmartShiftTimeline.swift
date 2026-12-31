import PWUsageCore
import SwiftUI

struct SmartShiftTimeline: View {
    let ready: EvTimelineModel.Ready
    let stops: EvMapStops?
    let reveal: (String) -> Void
    let openTrips: (String?) -> Void
    var openWeek: (String?) -> Void = { _ in }
    var returning: Binding<String?> = .constant(nil)
    var simulation = EvSimulationModel()
    var previewAPI: (any EvPreviewAPI)?
    var refresh: @MainActor () async -> Void = {}
    @State private var adjusting = false
    @State var state = SmartShiftTimelineState()
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.smartShiftOutlookWidth) private var outlookWidth

    private var wire: EvTimeline { simulation.display(ready) }
    var days: [EvTimeline.OutlookDay] {
        let source = simulation.chosen == nil ? ready.days : wire.outlook ?? ready.days
        return EvTimeline.displayDays(source, joined: ready.joined, current: editor.trips)
    }
    private var editor: EvTripsModel { ready.editor }
    private var zone: TimeZone { TimeZone(identifier: wire.timeZone) ?? .gmt }
    private var gaugeWidth: CGFloat {
        SmartShiftPageLayout.gaugeWidth(outlookColumn: outlookWidth, isAccessibilitySize: typeSize.isAccessibilitySize)
    }

    var body: some View {
        let days = self.days
        let keys = days.flatMap { $0.events.map(\.key) }
        let sections = TimelineDaySection.visible(days, rows: rows)
        VStack(alignment: .leading, spacing: 12) {
            heading(expandable: Set(sections.filter { !$0.compact }.map(\.id)))
            if simulation.dragging, let explanation = simulation.moveExplanation {
                Text(explanation).font(.callout)
            }
            if let message = simulation.message { Text(message).font(.callout) }
            if wire.needsChargingStop, !days.contains(where: \.needsStop) {
                Label("A later drive needs a charging stop.", systemImage: "exclamationmark.triangle")
                    .font(.callout)
            }
            if let error = editor.mutationError {
                Text(error).font(.callout).foregroundStyle(.secondary)
            }
            if Self.hasNoDriving(days), !simulation.dragging, !ready.updatingTrips {
                Text("No trips planned in the next three days.").font(.subheadline).foregroundStyle(.secondary)
            }
            track(sections)
                .modifier(TimelineWeather(ready: ready, sections: sections, folded: state.folded, stops: stops))
            footer(days)
        }
        .sheet(isPresented: $adjusting) {
            ChargeTimePicker(simulation: simulation, zone: zone, currency: wire.currencyCode,
                             apply: { adjusting = false; apply($0) })
        }
        .environment(\.timeZone, zone)
        .onChange(of: state.selected) { old, new in
            if new != nil || !simulation.undoing { simulation.cancel() }
            if let point = wire.points.first(where: { $0.key == new }), let key = point.sessionKey,
               ready.wire.previewToken != nil, canAdjust(point) {
                fetch(key)
            }
            if let old, let new {
                let groups = days.flatMap { TimelineGroup.rows(rows($0), trips: editor.trips) }
                if TimelineGroup.shouldReveal(from: old, to: new, in: groups) { reveal(new) }
            }
        }
        .task(id: returning.wrappedValue) {
            guard let key = returning.wrappedValue else { return }
            defer { returning.wrappedValue = nil }
            guard let trip = editor.trips.first(where: { $0.stableKey == key }),
                  let day = days.first(where: { $0.events.contains { $0.tripId == trip.id } }),
                  let point = day.events.first(where: { $0.tripId == trip.id }) else { return }
            state.restore(day: day.id, key: point.key)
            await Task.yield()
            reveal(point.key)
        }
        .onChange(of: editor.isWriting) { _, writing in if writing { simulation.tripWriteBegan() } }
        .onChange(of: simulation.chosen == nil) { _, restored in
            if restored { state.selected = nil }
        }
        .onChange(of: keys) { _, values in state.reconcile(keys: values) }
    }

    static func hasNoDriving(_ days: [EvTimeline.OutlookDay]) -> Bool {
        !days.isEmpty && days.allSatisfy { day in
            !day.needsStop && day.events.allSatisfy { $0.kind == .charge }
        }
    }

    private func track(_ sections: [TimelineDaySection]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Now · \(Int(wire.currentPct.rounded()))%")
                .font(.subheadline.bold())
                .gaugeMark("now", wire.currentPct)
            ForEach(sections) { section($0, today: $0.id == sections.first?.id) }
        }
        .padding(.leading, gaugeWidth + 10)
        .padding(.bottom, 5) // Keep the last folded day’s marker inside the rounded track.
        .timelineMap(editor: editor, stops: stops?.stops ?? [])
        .backgroundPreferenceValue(GaugeMarks.self) { marks in
            SmartShiftGauge(marks: marks, floor: wire.floorPct, selected: state.selected)
                .frame(width: gaugeWidth).frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func heading(expandable: Set<String>) -> some View {
        HStack {
            Text("Battery outlook").font(.headline)
            Spacer()
            Button { openWeek(nil) } label: {
                Image(systemName: "map").frame(minWidth: 44, minHeight: 44)
            }
            .accessibilityLabel("Show week map")
            if !expandable.isEmpty {
                let collapse = !expandable.isSubset(of: state.folded)
                Button(collapse ? "Collapse all" : "Expand all") {
                    state.selected = nil
                    state.folded = collapse ? expandable : []
                }
                .font(.subheadline).frame(minHeight: 44)
            }
        }
    }

    @ViewBuilder private func footer(_ days: [EvTimeline.OutlookDay]) -> some View {
        if let id = wire.reasonTripId, let trip = ready.joined.first(where: { $0.id == id }),
           !ready.days.contains(where: { $0.events.contains { $0.tripId == id } }) {
            let date = EvCalendarDateFormatting.coveredThrough(trip.date, locale: .current) ?? trip.date
            Text("This charge also helps with \(trip.displayTitle) on \(date).")
                .font(.callout)
        }
        if editor.trips.contains(where: { !$0.excluded && $0.skipReason == "location_not_found" }) {
            Text("Some trips are missing a location and aren’t included.").font(.callout).foregroundStyle(.secondary)
        }
        Button {
            let id = days.lazy.flatMap(\.events).first { $0.key == state.selected }?.tripId
            openTrips(editor.trips.first { $0.id == id }?.stableKey)
        } label: {
            Label("All Trips", systemImage: "list.bullet").frame(maxWidth: .infinity, minHeight: 44)
        }
    }

    @ViewBuilder
    private func section(_ section: TimelineDaySection, today: Bool) -> some View {
        let day = section.day
        let folded = state.folded.contains(day.id)
        let label = TimelineDayHeading(section: section, today: today, folded: folded,
                                       floor: wire.floorPct)
        if section.compact {
            label.gaugeMark(day.id, day.end)
        } else {
            Button { state.fold(day.id, keys: day.events.map(\.key)) } label: {
                label.frame(minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            sectionRows(day, rows: section.rows, folded: folded)
        }
    }

    @ViewBuilder
    private func sectionRows(_ day: EvTimeline.OutlookDay, rows: [ChargeRow], folded: Bool) -> some View {
        if (folded && !simulation.dragging) || rows.isEmpty {
            Color.clear.frame(height: 1).gaugeMark(day.id, day.end)
        } else {
            ForEach(TimelineGroup.rows(rows, trips: editor.trips)) { group in
                switch group.first {
                case .event(let point):
                    if point.kind == .trip {
                        outing([point] + group.rest)
                    } else {
                        event(point).id(point.key)
                            .accessibilityHidden(ready.updatingTrips)
                            .allowsHitTesting(!ready.updatingTrips)
                    }
                case .skipped(let point):
                    if let key = point.sessionKey {
                        Button("Charge skipped · Undo") { undo(key) }
                            .disabled(simulation.loading).font(.callout).frame(minHeight: 44)
                    }
                case .move(let option):
                    SmartShiftChargeMove(option: option, simulation: simulation, zone: zone,
                                         currency: wire.currencyCode) { apply(option) }
                }
            }
        }
    }

    // A direct selection change repositions the shared map and may also scroll to the new card.
    static func disclosureMotion(from selected: String?, tapping key: String, reduceMotion: Bool) -> Animation? {
        guard !reduceMotion, selected == nil || selected == key else { return nil }
        return .smooth(duration: 0.26)
    }

    private func toggleEvent(_ key: String) {
        withAnimation(Self.disclosureMotion(from: state.selected, tapping: key, reduceMotion: reduceMotion)) {
            state.select(key)
        }
    }

    private func outing(_ points: [EvTimeline.Point]) -> some View {
        TimelineOutingCard(points: points, editor: editor, minimum: wire.floorPct, simulation: simulation,
                           selected: state.selected, stops: stops?.stops ?? [],
                           toggle: toggleEvent, openMap: { openWeek($0) })
    }

    private func undo(_ key: String) {
        state.selected = nil
        fetch(key, undo: true)
    }

    private func fetch(_ key: String, undo: Bool = false) {
        guard !ready.updatingTrips, let previewAPI else { return }
        simulation.fetch(key, ready: ready, api: previewAPI, undo: undo, refresh: refresh)
    }

    private func canAdjust(_ point: EvTimeline.Point) -> Bool {
        guard let start = EvTimeline.instant(point.startAt), let issued = EvTimeline.instant(wire.asOf),
              let end = point.endAt.flatMap(EvTimeline.instant), end > .now else { return false }
        return start > .now || start.timeIntervalSince1970 == floor(issued.timeIntervalSince1970)
    }

    private func handle(_ point: EvTimeline.Point, _ charge: EvPlannedChargeSession) -> ChargeHandle? {
        guard let key = point.sessionKey, ready.wire.previewToken != nil, previewAPI != nil,
              canAdjust(point) else { return nil }
        func prepare() {
            if simulation.focus != key || simulation.message != nil { fetch(key) }
        }
        return ChargeHandle(interval: charge.interval(zone: zone), updating: ready.updatingTrips, pick: {
            prepare()
            adjusting = true
        }, begin: {
            prepare()
            return simulation.beginDrag()
        }, cancel: { simulation.endDrag($0) })
    }

    private func apply(_ option: EvChargeOption) {
        simulation.use(option, ready: ready)
        state.selected = nil
    }

    func rows(_ day: EvTimeline.OutlookDay) -> [ChargeRow] {
        var rows = day.events.map(ChargeRow.event)
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        for point in simulation.skippedPoints.values {
            if let start = EvTimeline.instant(point.startAt), calendar.isDate(day.date, inSameDayAs: start) {
                rows.append(.skipped(point))
            }
        }
        for option in simulation.moves where simulation.dragging {
            guard let time = option.charge?.startAt, let start = EvTimeline.instant(time) else { continue }
            if calendar.isDate(day.date, inSameDayAs: start) { rows.append(.move(option)) }
        }
        // A daily allowance may settle during an overnight charge. Draw its
        // intermediate level before the final charge level, on the same day.
        return rows.sorted { $0.settledAt < $1.settledAt }
    }

    @ViewBuilder
    private func controls(_ key: String) -> some View {
        if simulation.loading {
            ProgressView("Checking home charging times…")
        } else {
            VStack(alignment: .leading, spacing: 4) {
                if !simulation.moves.isEmpty {
                    Button("Adjust time") { adjusting = true }.frame(minHeight: 44)
                }
                skipControls(key)
                if simulation.state.edits.contains(where: { $0.sessionKey == key }) {
                    Button("Undo move") { undo(key) }.frame(minHeight: 44)
                }
                if !simulation.dragging, let reason = simulation.moveExplanation {
                    Text(reason).foregroundStyle(.secondary)
                }
                if let reason = simulation.options.first(where: { $0.edit.kind == "skip" })?.unavailableReason {
                    Text(reason).foregroundStyle(.secondary)
                }
                if simulation.message != nil {
                    Button("Retry") { fetch(key) }.frame(minHeight: 44)
                }
            }.font(.subheadline)
        }
    }

    @ViewBuilder
    private func skipControls(_ key: String) -> some View {
        let skip = simulation.options.first { $0.edit.kind == "skip" && $0.timeline != nil }
        if let next = wire.nextCharge(for: key, among: simulation.options),
           let charge = next.charge, let start = EvTimeline.instant(charge.startAt) {
            let time = start.formatted(Date.FormatStyle(timeZone: zone).weekday(.abbreviated).hour().minute())
            Button("Skip to \(time)") { apply(next) }.frame(minHeight: 44)
            if let skip {
                DisclosureGroup("Skip entirely") { skipEffect(skip) }
                    .id(key)
            }
        } else if let skip {
            if !simulation.moves.isEmpty { Text("No later window fits this charge.").foregroundStyle(.secondary) }
            skipEffect(skip)
        }
    }

    private func skipEffect(_ skip: EvChargeOption) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(simulation.effect(skip, baseline: ready.wire))
            Button("Skip without rescheduling") { apply(skip) }.frame(minHeight: 44)
        }.frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder
    private func event(_ point: EvTimeline.Point) -> some View {
        let expanded = state.selected == point.key
        let toggle = { toggleEvent(point.key) }
        let level = TimelineLevel(point: point, minimum: wire.floorPct)
        switch point.kind {
        case .trip: EmptyView() // Rendered together in TimelineOutingCard.
        case .charge:
            let stable = simulation.chosen ?? ready.wire
            if let charge = stable.sessions.first(where: { $0.key == point.sessionKey })?.charge {
                TimelineChargeCard(charge: charge, point: point, level: level, currency: wire.currencyCode,
                                   expanded: expanded, toggle: toggle, handle: handle(point, charge)) {
                    if let key = point.sessionKey, simulation.focus == key {
                        Divider()
                        controls(key)
                    }
                }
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
