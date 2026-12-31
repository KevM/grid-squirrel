import Foundation
import Observation
import PWUsageCore

@MainActor @Observable
final class EvSimulationModel {
    private(set) var state = EvChargeSimulation()
    private(set) var skippedPoints: [String: EvTimeline.Point] = [:]
    private(set) var chosen: EvTimeline?
    private(set) var focus: String?
    private(set) var options: [EvChargeOption] = []
    private(set) var undoing = false
    private(set) var loading = false
    var message: String?
    var accepted = false
    var candidate: EvChargeOption?
    private(set) var dragging = false
    private(set) var dragID = UUID().uuidString
    private var generation = 0
    @ObservationIgnored private var task: Task<Void, Never>?

    // Hover can update the gauge and fixed-size overlays, never the page's layout or answer.
    func display(_ ready: EvTimelineModel.Ready) -> EvTimeline {
        guard !ready.editor.isWriting, let wire = chosen,
              wire.revision == ready.wire.revision, wire.asOf == ready.wire.asOf else { return ready.wire }
        return wire
    }

    var moves: [EvChargeOption] {
        var starts = Set<String>()
        return options.filter { option in
            guard let charge = option.charge, option.edit.kind == "move" else { return false }
            return starts.insert(charge.startAt).inserted
        }
    }

    func effect(_ skip: EvChargeOption, baseline: EvTimeline) -> String {
        let current = chosen ?? baseline
        if let next = skip.timeline?.points.first(where: { point in
            point.kind == .trip && current.points.first { $0.key == point.key }?.afterPct != point.afterPct
        }), let before = current.points.first(where: { $0.key == next.key })?.afterPct {
            let level = next.afterPct.map { "\(Int($0.rounded()))%" } ?? "unknown"
            return "After the next affected trip · \(Int(before.rounded()))% → \(level) if skipped"
        }
        return skip.timeline?.firstShortfallAt == nil ? "No change to visible trips." : "Skipping risks a low battery."
    }

    func reset() {
        cancel()
        state = EvChargeSimulation()
        skippedPoints = [:]
        chosen = nil
        message = nil
        accepted = false
    }

    func target(_ option: EvChargeOption, active: Bool) {
        guard dragging, focus == option.edit.sessionKey else { return }
        if active {
            if candidate?.id != option.id { candidate = option }
        } else if candidate?.id == option.id {
            candidate = nil
        }
    }

    func beginDrag() -> String {
        dragID = UUID().uuidString
        dragging = true
        return dragID
    }

    func endDrag(_ id: String) {
        guard id == dragID else { return }
        candidate = nil
        dragging = false
    }

    func cancel() {
        dragging = false
        dragID = UUID().uuidString
        generation += 1
        task?.cancel()
        task = nil
        options = []
        candidate = nil
        focus = nil
        loading = false
        undoing = false
    }

    func use(_ option: EvChargeOption, ready: EvTimelineModel.Ready) {
        guard ready.editor.isCurrent(), !ready.editor.isWriting, ready.editor.trips == ready.joined,
              ready.expiry > .now, options.contains(where: { $0.edit == option.edit }),
              let wire = option.timeline, valid(wire, for: ready.wire) else { return }
        if option.edit.kind == "skip" {
            skippedPoints[option.edit.sessionKey] = (chosen ?? ready.wire).points.first {
                $0.sessionKey == option.edit.sessionKey
            }
        }
        state.apply(option.edit)
        chosen = wire
        accepted = false
        cancel()
    }

    @discardableResult
    func fetch(_ key: String, ready: EvTimelineModel.Ready, api: any EvPreviewAPI,
               undo: Bool = false, refresh: @escaping @MainActor () async -> Void) -> Task<Void, Never>? {
        cancel()
        message = nil
        var proposed = state
        if undo { proposed.undo(key) }
        if undo, proposed.edits.isEmpty {
            reset()
            return nil
        }
        let request = generation
        undoing = undo
        loading = true
        focus = key
        task = Task { [weak self] in
            do {
                let response = try await api.preview(site: ready.request.site, baseline: ready.wire,
                                                     focus: key, edits: proposed.edits)
                guard let self, generation == request, !Task.isCancelled else { return }
                undoing = false
                loading = false
                guard ready.editor.isCurrent(), ready.editor.trips == ready.joined, ready.expiry > .now,
                      valid(response.timeline, for: ready.wire) else { return }
                if undo {
                    skippedPoints[key] = nil
                    state = proposed
                    chosen = response.timeline
                    accepted = false
                    cancel()
                    return
                }
                let start = response.timeline.sessions.first { $0.key == key }?.charge.startAt
                options = response.options.filter { option in
                    guard let wire = option.timeline, self.valid(wire, for: ready.wire),
                          option.edit.sessionKey == key else { return false }
                    return option.edit.kind == "skip" || option.charge?.startAt != start
                }
            } catch {
                guard let self, generation == request, !Task.isCancelled, ready.editor.isCurrent() else { return }
                await handle(error, ready: ready, refresh: refresh)
            }
        }
        return task
    }

    private func handle(_ error: Error, ready: EvTimelineModel.Ready, refresh: @MainActor () async -> Void) async {
        task = nil
        undoing = false
        loading = false
        switch error {
        case PWUsageAPIError.requestRejected(404, _), PWUsageAPIError.requestRejected(405, _):
            reset()
            ready.unavailable()
        case PWUsageAPIError.requestRejected(409, _):
            reset()
            message = "The plan changed. Refreshing your recommendation."
            await refresh()
        default:
            message = "Couldn’t load alternative times. Try again."
        }
    }

    private func valid(_ wire: EvTimeline, for baseline: EvTimeline) -> Bool {
        wire.vehicleJobId == baseline.vehicleJobId && wire.revision == baseline.revision
            && wire.asOf == baseline.asOf && wire.outlook != nil
    }
}
