import Foundation
import Observation
import PWUsageCore

@MainActor @Observable
final class SmartShiftSimulation<Editor: EvTripEditor> {
    typealias Ready = SmartShiftTimelineModel<Editor>.Ready
    @ObservationIgnored private var write: ((Ready, EvSavedChargePlan?) throws -> Void)?
    private(set) var restoring = false
    var saveError: String?
    var recovery: String?

    private(set) var state = EvChargeSimulation()
    private(set) var skippedPoints: [String: EvTimeline.Point] = [:]
    private(set) var chosen: EvTimeline?
    private(set) var focus: String?
    private(set) var options: [EvChargeOption] = []
    private(set) var undoing = false
    private(set) var loading = false
    var message: String?
    var candidate: EvChargeOption?
    private(set) var dragging = false
    private(set) var dragID = UUID().uuidString
    private var generation = 0
    @ObservationIgnored private var task: Task<Void, Never>?

    // Hover can update the gauge and fixed-size overlays, never the page's layout or answer.
    func display(_ ready: Ready) -> EvTimeline {
        guard !ready.editor.isWriting, let wire = chosen,
              wire.revision == ready.wire.revision, wire.asOf == ready.wire.asOf else { return ready.wire }
        return wire
    }

    var moveExplanation: String? {
        if let blocked = options.first(where: { $0.edit.kind == "move" && $0.unavailableReason != nil }) {
            return blocked.unavailableReason
        }
        guard !loading, focus != nil, message == nil, moves.isEmpty else { return nil }
        return "No other home charging time fits before departure."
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

    // Cancel transient interactions. A rejected write may leave the same baseline
    // installed, so only a new baseline should replace the committed choice.
    func tripWriteBegan() {
        cancel()
        message = nil
    }

    func reset() {
        cancel()
        saveError = nil
        recovery = nil
        restoring = false
        state = EvChargeSimulation()
        skippedPoints = [:]
        chosen = nil
        message = nil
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

    func use(_ option: EvChargeOption, ready: Ready) {
        guard !restoring, ready.editor.isCurrent(), !ready.editor.isWriting, ready.editor.trips == ready.joined,
              ready.expiry > .now, options.contains(where: { $0.edit == option.edit }),
              let wire = option.timeline, valid(wire, for: ready.wire) else { return }
        let previous = chosen ?? ready.wire
        var proposed = state
        proposed.apply(option.edit)
        guard commit(proposed, wire: wire, ready: ready) else {
            cancel()
            return
        }
        if option.edit.kind == "skip" {
            skippedPoints[option.edit.sessionKey] = previous.points.first {
                $0.sessionKey == option.edit.sessionKey
            }
        } else {
            skippedPoints[option.edit.sessionKey] = nil
        }
        cancel()
    }

    @discardableResult
    func fetch(_ key: String, ready: Ready, api: any EvPreviewAPI,
               undo: Bool = false, refresh: @escaping @MainActor () async -> Void) -> Task<Void, Never>? {
        guard !restoring else { return nil }
        cancel()
        message = nil
        var proposed = state
        if undo { proposed.undo(key) }
        if undo, proposed.edits.isEmpty {
            restoreRecommendation(ready)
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
                    if commit(proposed, wire: response.timeline, ready: ready) {
                        skippedPoints[key] = nil
                    }
                    cancel()
                    return
                }
                options = alternatives(response, key: key, baseline: ready.wire)
            } catch {
                guard let self, generation == request, !Task.isCancelled, ready.editor.isCurrent() else { return }
                await handle(error, ready: ready, refresh: refresh)
            }
        }
        return task
    }

    private func alternatives(_ response: EvChargePreview, key: String,
                              baseline: EvTimeline) -> [EvChargeOption] {
        let start = response.timeline.sessions.first { $0.key == key }?.charge.startAt
        return response.options.filter { option in
            guard option.edit.sessionKey == key else { return false }
            guard let wire = option.timeline else { return option.unavailableReason != nil }
            guard valid(wire, for: baseline) else { return false }
            return option.edit.kind == "skip" || option.charge?.startAt != start
        }
    }

    private func handle(_ error: Error, ready: Ready, refresh: @MainActor () async -> Void) async {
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

    enum SaveError: Error { case expired, unavailable }

    func persistChanges(store: any ChargeChoiceStore, scope: SolarForecastSiteScope,
                        now: @escaping () -> Date, onChange: @escaping () -> Void) {
        write = { ready, plan in
            let date = now()
            guard ready.editor.isCurrent(), !ready.editor.isWriting, ready.editor.trips == ready.joined,
                  ready.request.site == scope.siteID, ready.request.account == scope.accountScopeID,
                  ready.expiry > date else { throw SaveError.expired }
            if let plan, !plan.applies(to: ready.request.plan, timeZone: ready.wire.timeZone, now: date) {
                throw SaveError.unavailable
            }
            try store.saveChoice(plan, job: ready.request.plan.id, for: scope)
            onChange()
        }
    }

    /// Only publish an edit once the device has accepted it. Hover and cancellation never come here.
    private func commit(_ proposed: EvChargeSimulation, wire: EvTimeline, ready: Ready) -> Bool {
        do {
            if let write {
                guard let plan = EvSavedChargePlan(plan: ready.request.plan, baseline: ready.wire,
                                                   adjusted: wire, edits: proposed.edits) else {
                    throw SaveError.unavailable
                }
                try write(ready, plan)
            }
            state = proposed
            chosen = wire
            recovery = nil
            saveError = nil
            return true
        } catch {
            saveError = "Couldn’t apply that change. Your previous plan is still active."
            return false
        }
    }

    func restoreRecommendation(_ ready: Ready) {
        do {
            try write?(ready, nil)
            reset()
        } catch {
            saveError = "Couldn’t restore the recommendation. Try again."
        }
    }

    /// The server issues new gap identifiers for each forecast. Resolve saved times against fresh options.
    func resume(_ plan: EvSavedChargePlan, ready: Ready, api: any EvPreviewAPI,
                now: () -> Date) async throws {
        reset()
        restoring = true
        let token = generation
        defer { if generation == token { restoring = false } }
        guard plan.applies(to: ready.request.plan, timeZone: ready.wire.timeZone, now: now()) else {
            throw SaveError.unavailable
        }
        var proposed = EvChargeSimulation()
        var skipped: [String: EvTimeline.Point] = [:]
        var result = ready.wire
        for choice in plan.choices {
            guard let key = ready.wire.sessions.first(where: { $0.charge.deadlineAt == choice.deadline })?.key
            else { throw SaveError.unavailable }
            let response = try await api.preview(site: ready.request.site, baseline: ready.wire,
                                                 focus: key, edits: proposed.edits)
            try Task.checkCancellation()
            guard token == generation, ready.editor.isCurrent(), !ready.editor.isWriting,
                  ready.editor.trips == ready.joined, ready.expiry > now() else { throw SaveError.expired }
            guard let option = choice.option(in: response, key: key),
                  let wire = option.timeline, valid(wire, for: ready.wire) else { throw SaveError.unavailable }
            if option.edit.kind == "skip" {
                skipped[key] = result.points.first { $0.sessionKey == key }
            }
            proposed.apply(option.edit)
            result = wire
        }
        guard let updated = EvSavedChargePlan(plan: ready.request.plan, baseline: ready.wire,
                                              adjusted: result, edits: proposed.edits),
            updated.choices == plan.choices else { throw SaveError.unavailable }
        if updated != plan { try write?(ready, updated) }
        state = proposed
        skippedPoints = skipped
        chosen = result
    }

    /// Switching jobs or tabs retires the old persistence callback before any
    /// restored edit can be applied to the next timeline.
    func open(_ ready: Ready?, selected: Bool, scope: SolarForecastSiteScope?,
              api: (any EvPreviewAPI)?, persistence: Persistence) async {
        reset()
        write = nil
        guard selected, !Task.isCancelled, let ready, let scope, let api,
              ready.request.account == scope.accountScopeID, ready.request.site == scope.siteID else { return }
        persistChanges(store: persistence.store, scope: scope, now: persistence.now, onChange: persistence.onChange)
        await resumeSavedCharges(ready, store: persistence.store, scope: scope, api: api, now: persistence.now)
    }

    struct Persistence {
        let store: any ChargeChoiceStore
        let now: () -> Date
        let onChange: () -> Void
    }

    func resumeSavedCharges(_ ready: Ready, store: any ChargeChoiceStore, scope: SolarForecastSiteScope,
                            api: any EvPreviewAPI, now: () -> Date) async {
        let job = ready.request.plan.id
        do {
            guard let saved = try store.choices(for: scope)[job] else { return }
            try await resume(saved, ready: ready, api: api, now: now)
        } catch SmartShiftSimulation.SaveError.unavailable {
            guard !Task.isCancelled, ready.editor.isCurrent() else { return }
            restoreRecommendation(ready)
            message = "Your saved times no longer fit. Showing the recommendation."
        } catch {
            guard !Task.isCancelled, ready.editor.isCurrent(), ready.expiry > now() else { return }
            recovery = "Couldn’t check your saved plan."
        }
    }
}
