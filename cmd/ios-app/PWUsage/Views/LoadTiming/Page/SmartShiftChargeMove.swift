import PWUsageCore
import SwiftUI
import UniformTypeIdentifiers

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

/// Keep each drop target at its original position while the user compares outcomes.
struct SmartShiftChargeMove: View {
    let option: EvChargeOption
    let simulation: EvSimulationModel
    let zone: TimeZone
    let currency: String
    let apply: () -> Void

    var body: some View {
        if let charge = option.charge {
            Button(action: apply) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(charge.interval(zone: zone)).bold()
                    let cost = charge.estimatedCost.formatted(.currency(code: currency))
                    let energy = charge.wallKwh.formatted(.number.precision(.fractionLength(1)))
                    Text("Move here · \(energy) kWh · \(cost)")
                    if let warning = option.warning { Text(warning) }
                }
                .font(.caption).padding(8)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .background { ChargeTargetFill(simulation: simulation, id: option.id) }
                .overlay {
                    RoundedRectangle(cornerRadius: 10).stroke(.tint, style: StrokeStyle(dash: [5, 4]))
                }
            }
            .dropDestination(for: String.self) { items, _ in
                guard simulation.dragging, items == [simulation.dragID] else { return false }
                apply()
                return true
            } isTargeted: { active in
                simulation.target(option, active: active)
            }
        }
    }
}

// Keep hover observation below the drop destination so the target itself stays mounted.
private struct ChargeTargetFill: View {
    let simulation: EvSimulationModel
    let id: String

    var body: some View {
        RoundedRectangle(cornerRadius: 10).fill(.tint.opacity(simulation.candidate?.id == id ? 0.22 : 0.05))
    }
}

/// A tap opens the picker. The native drag session handles scrolling near the screen edges.
struct ChargeHandle: UIViewRepresentable {
    let interval: String
    var updating = false
    let pick: () -> Void
    let begin: () -> String
    let cancel: (String) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> UIButton {
        let button = UIButton(type: .system)
        button.setImage(UIImage(systemName: "line.3.horizontal"), for: .normal)
        button.accessibilityLabel = "Adjust charge time"
        button.accessibilityHint = "Choose another time or touch and hold to drag."
        button.addTarget(context.coordinator, action: #selector(Coordinator.tap), for: .touchUpInside)
        let drag = UIDragInteraction(delegate: context.coordinator)
        drag.isEnabled = true
        button.addInteraction(drag)
        return button
    }

    func updateUIView(_ button: UIButton, context: Context) {
        context.coordinator.handle = self
        button.accessibilityValue = interval
        button.isUserInteractionEnabled = !updating
        for case let drag as UIDragInteraction in button.interactions {
            drag.isEnabled = !updating
        }
    }

    final class Coordinator: NSObject, UIDragInteractionDelegate {
        var handle: ChargeHandle
        init(_ handle: ChargeHandle) { self.handle = handle }
        @objc func tap() {
            if !handle.updating { handle.pick() }
        }

        static func provider(_ id: String) -> NSItemProvider {
            let provider = NSItemProvider()
            provider.registerDataRepresentation(forTypeIdentifier: UTType.utf8PlainText.identifier,
                                                visibility: .ownProcess) { completion in
                completion(Data(id.utf8), nil)
                return nil
            }
            return provider
        }

        func dragInteraction(_: UIDragInteraction, itemsForBeginning session: any UIDragSession) -> [UIDragItem] {
            guard !handle.updating else { return [] }
            let id = handle.begin()
            session.localContext = id
            let item = UIDragItem(itemProvider: Self.provider(id))
            let interval = handle.interval
            item.previewProvider = {
                let label = UILabel()
                label.text = "  ⚡︎ \(interval)  "
                label.font = .preferredFont(forTextStyle: .headline)
                label.backgroundColor = .secondarySystemBackground
                label.sizeToFit()
                label.frame.size.height = 44
                return UIDragPreview(view: label)
            }
            return [item]
        }

        func dragInteraction(_: UIDragInteraction, sessionIsRestrictedToDraggingApplication _: any UIDragSession)
            -> Bool { true }

        func dragInteraction(_: UIDragInteraction, session: any UIDragSession,
                             didEndWith operation: UIDropOperation) {
            if operation == .cancel || operation == .forbidden, let id = session.localContext as? String {
                handle.cancel(id)
            }
        }
    }
}

struct ChargeTimePicker: View {
    let simulation: EvSimulationModel
    let zone: TimeZone
    let currency: String
    let apply: (EvChargeOption) -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                if simulation.loading {
                    ProgressView("Checking home charging times…")
                } else if let message = simulation.message {
                    Text(message)
                } else {
                    if let reason = simulation.moveExplanation { Text(reason).foregroundStyle(.secondary) }
                    ForEach(simulation.moves) { option in
                        if let charge = option.charge, let start = EvTimeline.instant(charge.startAt) {
                            Button { apply(option) } label: {
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(start, format: .dateTime.weekday(.wide).month().day())
                                        .font(.caption).foregroundStyle(.secondary)
                                    Text(charge.interval(zone: zone)).font(.headline)
                                    let cost = charge.estimatedCost.formatted(.currency(code: currency))
                                    let target = Int(charge.toSocPct.rounded())
                                    Text("To \(target)% · \(cost)").foregroundStyle(.secondary)
                                    if let warning = option.warning { Text(warning).font(.caption) }
                                }
                            }
                        }
                    }
                }
            }
            .navigationTitle("Adjust charge time")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
            }
        }
        .environment(\.timeZone, zone)
        .presentationDetents([.medium, .large])
    }
}
