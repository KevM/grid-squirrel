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
    private var editor: EvTripsModel { ready.editor }
    private var zone: TimeZone { TimeZone(identifier: wire.timeZone) ?? .gmt }
    private var gaugeWidth: CGFloat {
        SmartShiftPageLayout.gaugeWidth(outlookColumn: outlookWidth, isAccessibilitySize: typeSize.isAccessibilitySize)
    }

    var body: some View {
        let outlook = simulation.outlook(ready)
        let sections = outlook.sections
        VStack(alignment: .leading, spacing: 12) {
            heading(expandable: outlook.expandable)
            if simulation.dragging, let explanation = simulation.moveExplanation {
                Text(explanation).font(.callout)
            }
            if let message = simulation.message { Text(message).font(.callout) }
            if outlook.needsLaterStop {
                Label("A later drive needs a charging stop.", systemImage: "exclamationmark.triangle")
                    .font(.callout)
            }
            if let error = editor.mutationError {
                Text(error).font(.callout).foregroundStyle(.secondary)
            }
            if outlook.showsEmptyMessage {
                Text("No trips planned in the next three days.").font(.subheadline).foregroundStyle(.secondary)
            }
            track(sections)
                .modifier(TimelineWeather(ready: ready, sections: sections, folded: state.folded, stops: stops))
            footer(outlook)
        }
        .sheet(isPresented: $adjusting) {
            ChargeTimePicker(simulation: simulation, zone: zone, currency: wire.currencyCode,
                             apply: { adjusting = false; apply($0) })
        }
        .environment(\.timeZone, zone)
        .onChange(of: state.selected) { old, new in
            if let key = simulation.selectionChanged(to: new, ready: ready, now: .now) { fetch(key) }
            if let old, let new, simulation.outlook(ready).shouldReveal(from: old, to: new) { reveal(new) }
        }
        .task(id: returning.wrappedValue) {
            guard let key = returning.wrappedValue else { return }
            defer { returning.wrappedValue = nil }
            guard let target = outlook.destination(for: key) else { return }
            state.restore(day: target.day, key: target.key)
            await Task.yield()
            reveal(target.key)
        }
        .onChange(of: editor.isWriting) { _, writing in if writing { simulation.tripWriteBegan() } }
        .onChange(of: simulation.chosen == nil) { _, restored in
            if restored { state.selected = nil }
        }
        .onChange(of: outlook.keys) { _, values in state.reconcile(keys: values) }
    }

    private func track(_ sections: [TimelineDaySection]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 6) {
                Text("Now")
                TimelineBattery(percent: wire.currentPct)
            }
            .accessibilityElement(children: .combine)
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

    @ViewBuilder private func footer(_ outlook: TimelineOutlook) -> some View {
        if let explanation = outlook.laterTripMessage {
            Text(explanation).font(.callout)
        }
        if outlook.hasMissingLocations {
            Text("Some trips are missing a location and aren’t included.").font(.callout).foregroundStyle(.secondary)
        }
        Button {
            openTrips(outlook.tripKey(for: state.selected))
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

    private func handle(_ point: EvTimeline.Point, _ charge: EvPlannedChargeSession) -> ChargeHandle? {
        guard previewAPI != nil, let key = simulation.adjustableKey(point, ready: ready, now: .now) else { return nil }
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
        let choices = TimelineSkipChoices(key: key, wire: wire, options: simulation.options)
        if let next = choices.later {
            Button(next.label) { apply(next.option) }.frame(minHeight: 44)
            if let skip = choices.skip {
                DisclosureGroup("Skip entirely") { skipEffect(skip) }
                    .id(key)
            }
        } else if let skip = choices.skip {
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
