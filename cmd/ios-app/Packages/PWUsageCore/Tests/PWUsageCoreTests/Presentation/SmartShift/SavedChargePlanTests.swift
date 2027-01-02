#if DEBUG
    import Foundation
    import PWUsageCore
    @testable import PWUsageHistory
    @testable import PWUsagePresentation
    import Testing

    extension EvPlanStore: ChargeChoiceStore {}

    private typealias EvTimelineModel = SmartShiftTimelineModel<EvTripEditor>
    private typealias EvSimulationModel = SmartShiftSimulation<EvTripEditor>

    @MainActor
    extension TimelineExample {
        var ready: SmartShiftTimelineModel<EvTripEditor>.Ready {
            let value = sample
            let editor = EvTripEditor(api: nil, siteID: "demo", jobID: value.plan.id, initialTrips: value.joined,
                                      isCurrent: { true }, onChanged: { _ in })
            let request = EvTimelineModel.Request(site: "demo", account: nil, generation: 1, location: 0,
                                                  forecast: "sample", zone: "GMT", plan: value.plan, trips: [])
            return .init(request: request, wire: value.wire, days: value.days, editor: editor,
                         expiry: value.expiry, joined: value.joined)
        }
    }

    @MainActor
    @Suite("Saved Smart Shift charges")
    struct SavedChargePlanTests {
        private let scope = SolarForecastSiteScope(accountScopeID: "owner", siteID: "demo")
        private let date = TimelineExample.now.addingTimeInterval(6 * 3600)

        private final class Preview: EvPreviewAPI {
            var gap = "original-gap"
            var offersMove = true
            var offline = false
            var disabled = false

            func preview(site _: String, baseline: EvTimeline, focus: String,
                         edits _: [EvChargeEdit]) async throws -> EvChargePreview {
                if disabled { throw PWUsageAPIError.requestRejected(statusCode: 404, message: nil) }
                if offline { throw URLError(.notConnectedToInternet) }
                var choices = [(EvChargeEdit(sessionKey: focus), TimelineExample.skipped.ready.wire)]
                if offersMove {
                    choices.append((EvChargeEdit(sessionKey: focus, gapKey: gap), TimelineExample.moved.ready.wire))
                }
                return EvChargePreview(sample: baseline, alternatives: choices)
            }
        }

        private var ready: EvTimelineModel.Ready { makeReady() }

        private func makeReady(plan: EvVehicleChargePlan? = nil) -> EvTimelineModel.Ready {
            let sample = TimelineExample.busy.ready
            let request = EvTimelineModel.Request(site: scope.siteID, account: scope.accountScopeID,
                                                  generation: 1, location: 0, forecast: "sample", zone: "GMT",
                                                  plan: plan ?? sample.request.plan, trips: [])
            return .init(request: request, wire: sample.wire, days: sample.days, editor: sample.editor,
                         expiry: .distantFuture, joined: sample.joined)
        }

        @Test("Only a completed change persists and a fresh forecast resolves it with a new gap ID")
        func saveAndRestore() async throws {
            let store = EvPlanFixtures.makeStore()
            defer { try? store.removeAll() }
            let model = EvSimulationModel()
            model.persistChanges(store: store, scope: scope, now: { date }, onChange: {})
            let api = Preview()
            let ready = ready
            await model.fetch("charge-0", ready: ready, api: api, refresh: {})?.value
            let move = try #require(model.moves.first)
            let drag = model.beginDrag()
            model.target(move, active: true)
            model.endDrag(drag)
            #expect(try store.choices(for: scope).isEmpty)
            model.use(move, ready: ready)
            let saved = try #require(try store.choices(for: scope)["car"])
            let movedStart = try #require(saved.choices.first?.start.flatMap(EvTimeline.instant))
            #expect(!saved.applies(to: ready.request.plan, timeZone: "GMT", now: movedStart))
            let encoded = try #require(String(data: try JSONEncoder().encode(saved), encoding: .utf8))
            for field in ["gapKey", "sessionKey", "previewToken", "tripId", "latitude", "original-gap"] {
                #expect(!encoded.contains(field))
            }
            let other = SolarForecastSiteScope(accountScopeID: "another", siteID: scope.siteID)
            #expect(try store.choices(for: other).isEmpty)
            model.persistChanges(store: store, scope: other, now: { date }, onChange: {})
            model.restoreRecommendation(ready)
            #expect(model.saveError != nil && model.chosen != nil)
            #expect(try store.choices(for: scope)["car"] == saved)
            let reopened = EvSimulationModel()
            reopened.persistChanges(store: store, scope: scope, now: { date }, onChange: {})
            api.gap = "new-gap"
            try await reopened.resume(saved, ready: ready, api: api, now: { date })
            #expect(reopened.state.edits.first?.gapKey == "new-gap")
            #expect(reopened.display(ready).sessions.first?.charge.startAt == TimelineExample.time(0, 16))
            let answer = SmartShiftAnswer(headline: "Tonight")
            #expect(reopened.timelineAnswer(answer, ready: ready).barHeadline == "Charge moved")
            reopened.restoreRecommendation(ready)
            #expect(try store.choices(for: scope).isEmpty)
            #expect(reopened.display(ready) == ready.wire)
        }

        @Test("A skip survives reopening and the next move replaces it immediately")
        func savedSkip() async throws {
            let ready = ready
            let store = EvPlanFixtures.makeStore()
            defer { try? store.removeAll() }
            let model = EvSimulationModel()
            model.persistChanges(store: store, scope: scope, now: { date }, onChange: {})
            let api = Preview()
            await model.fetch("charge-0", ready: ready, api: api, refresh: {})?.value
            model.use(try #require(model.options.first), ready: ready)
            let saved = try #require(try store.choices(for: scope)["car"])
            model.reset()
            try await model.resume(saved, ready: ready, api: api, now: { date })
            #expect(model.skippedPoints["charge-0"] != nil)
            #expect(model.display(ready).sessions.map(\.key) == ["charge-1"])
            await model.fetch("charge-0", ready: ready, api: api, refresh: {})?.value
            model.use(try #require(model.moves.first), ready: ready)
            #expect(model.skippedPoints.isEmpty)
            model.reset()
            #expect(try store.choices(for: scope)["car"]?.choices.first?.start == TimelineExample.time(0, 16))
            try store.markLocationPending(for: scope)
            #expect(try store.choices(for: scope).isEmpty)
        }

        @Test("Undo removes the last persisted move and requests a reminder update")
        func undo() async throws {
            let store = EvPlanFixtures.makeStore()
            defer { try? store.removeAll() }
            let model = EvSimulationModel()
            var updates = 0
            model.persistChanges(store: store, scope: scope, now: { date }, onChange: { updates += 1 })
            let ready = ready
            await model.fetch("charge-0", ready: ready, api: Preview(), refresh: {})?.value
            model.use(try #require(model.moves.first), ready: ready)
            #expect(updates == 1)
            await model.fetch("charge-0", ready: ready, api: Preview(), undo: true, refresh: {})?.value
            #expect(updates == 2)
            #expect(try store.choices(for: scope).isEmpty)
            #expect(model.chosen == nil)
        }

        @Test("A missing time cannot turn into a skip or an unrelated charge")
        func unavailable() async throws {
            let ready = ready
            let saved = try #require(EvSavedChargePlan(
                plan: ready.request.plan, baseline: ready.wire, adjusted: TimelineExample.moved.ready.wire,
                edits: [.init(sessionKey: "charge-0", gapKey: "gap")]))
            #expect(!saved.applies(to: ready.request.plan, timeZone: "GMT", now: date.addingTimeInterval(86400 * 3)))
            let api = Preview()
            api.offersMove = false
            let model = EvSimulationModel()
            await #expect(throws: EvSimulationModel.SaveError.unavailable) {
                try await model.resume(saved, ready: ready, api: api, now: { date })
            }
            #expect(model.chosen == nil && !model.restoring)
        }

        @Test func simulation() async throws {
            let sample = TimelineExample.busy.ready
            var retired = false
            let ready = EvTimelineModel.Ready(request: sample.request, wire: sample.wire, days: sample.days,
                                              editor: sample.editor, expiry: .distantFuture, joined: sample.joined,
                                              unavailable: { retired = true })
            let model = EvSimulationModel()
            let api = Preview()
            let key = "charge-0"
            await model.fetch(key, ready: ready, api: api, refresh: {})?.value
            model.use(try #require(model.options.first), ready: ready)
            let skipped = model.display(ready)
            #expect(skipped.outlook?[1].low == 10)
            #expect(skipped.sessions.map(\.key) == ["charge-1"])
            await model.fetch(key, ready: ready, api: api, undo: true, refresh: {})?.value
            #expect(model.display(ready) == ready.wire)
            await model.fetch(key, ready: ready, api: api, refresh: {})?.value
            let move = try #require(model.moves.first)
            let drag = model.beginDrag()
            model.target(move, active: true)
            #expect(model.dragging)
            #expect(model.display(ready) == ready.wire)
            #expect(model.candidate?.timeline == move.timeline)
            model.endDrag(drag)
            model.target(move, active: true)
            #expect(model.candidate == nil)
            #expect(!model.dragging)
            #expect(model.display(ready) == ready.wire)
            #expect(model.state.edits.isEmpty)
            model.cancel()
            await model.fetch(key, ready: ready, api: api, refresh: {})?.value
            let next = model.beginDrag()
            model.endDrag(drag)
            #expect(next != drag && model.dragging)
            model.use(move, ready: ready)
            #expect(!model.dragging)
            #expect(model.display(ready).sessions.first?.charge.startAt == TimelineExample.time(0, 16))
            model.reset()
            #expect(model.display(ready) == ready.wire)
            await model.fetch(key, ready: ready, api: api, refresh: {})?.value
            model.use(move, ready: ready)
            #expect(model.chosen != nil)
            api.disabled = true
            await model.fetch(key, ready: ready, api: api, refresh: {})?.value
            #expect(retired)
            #expect(model.chosen == nil && model.state.edits.isEmpty)
        }

        @Test func plugInAfterTheLastStopEvenWhenChargingTheNextDay() {
            let sample = TimelineExample.busy.ready
            let trips = Array(TimelineExample.trips.prefix(3))
            let wire = EvTimeline.demo(plan: sample.request.plan, trips: trips, efficiency: 0.8,
                                       zone: .gmt, now: TimelineExample.now, skippingFirst: true)
            let ready = EvTimelineModel.Ready(request: sample.request, wire: wire, days: wire.outlook ?? [],
                                              editor: sample.editor, expiry: .distantFuture, joined: trips)
            let hero = EvSimulationModel().timelineAnswer(.init(headline: "Plug in"), ready: ready)
            #expect(hero.headline == "Plug in after Groceries")
        }

        @Test func heroShowsAppliedChangesAndRestoresTheRecommendation() async throws {
            let sample = TimelineExample.busy.ready
            let ready = EvTimelineModel.Ready(request: sample.request, wire: sample.wire, days: sample.days,
                                              editor: sample.editor, expiry: .distantFuture, joined: sample.joined)
            let model = EvSimulationModel()
            let answer = SmartShiftAnswer(headline: "Plug in tonight", savings: "Save about $3", menuLine: "Tonight")
            func hero() -> SmartShiftAnswer { model.timelineAnswer(answer, ready: ready) }
            let baseline = hero()
            #expect(baseline.adjustment == nil)
            #expect(baseline.headline == "Plug in after Soccer practice")
            await model.fetch("charge-0", ready: ready, api: Preview(), refresh: {})?.value
            let move = try #require(model.moves.first)
            _ = model.beginDrag()
            model.target(move, active: true)
            #expect(hero() == baseline)
            model.use(move, ready: ready)
            let moved = hero()
            model.tripWriteBegan()
            #expect(hero() == moved)
            #expect(moved.barHeadline == "Charge moved")
            #expect(moved.headline == baseline.headline)
            #expect(moved.detail?.hasPrefix("Today · ") == true)
            #expect(moved.menuLine == moved.barHeadline)
            #expect(moved.savings == nil)
            #expect(moved.detail != baseline.detail)
            let style = Date.FormatStyle(timeZone: .gmt).weekday(.abbreviated).hour().minute()
            let original = TimelineExample.now.addingTimeInterval(20 * 3600).formatted(style)
            #expect(moved.adjustment?.comparison == "Moved from \(original)")
            model.reset()
            #expect(hero() == baseline)
            await model.fetch("charge-0", ready: ready, api: Preview(), refresh: {})?.value
            model.use(try #require(model.options.first), ready: ready)
            #expect(hero().barHeadline == "Charge skipped")
            let next = TimelineExample.now.addingTimeInterval(44 * 3600)
            let weekday = next.formatted(Date.FormatStyle(timeZone: .gmt).weekday(.wide))
            let time = next.formatted(Date.FormatStyle(timeZone: .gmt).hour().minute())
            #expect(hero().headline == "Plug in after Dinner")
            #expect(hero().detail?.hasPrefix("\(weekday) · \(time)") == true)
            #expect(hero().savings == nil)
            await model.fetch("charge-0", ready: ready, api: Preview(), undo: true, refresh: {})?.value
            #expect(hero() == baseline)
        }

        @Test func leavingThePreviousTargetCannotClearTheNextPreview() async throws {
            let sample = TimelineExample.busy.ready
            let ready = EvTimelineModel.Ready(request: sample.request, wire: sample.wire, days: sample.days,
                                              editor: sample.editor, expiry: .distantFuture, joined: sample.joined)
            let model = EvSimulationModel()
            let key = "charge-0"
            await model.fetch(key, ready: ready, api: Preview(), refresh: {})?.value
            let move = try #require(model.moves.first)
            let drag = model.beginDrag()
            model.target(move, active: true)
            let adjacent = EvChargeEdit(sessionKey: key, gapKey: "next")
            let other = EvChargePreview(sample: ready.wire, alternatives: [(adjacent, ready.wire)])
            let second = try #require(other.options.first)
            model.target(second, active: true)
            model.target(move, active: false)
            #expect(model.candidate?.id == second.id)
            model.target(second, active: false)
            #expect(model.candidate == nil)
            model.endDrag(drag)
        }

        @Test("Only the active timeline for this account can restore a saved choice")
        func scopedReopen() async throws {
            let store = EvPlanFixtures.makeStore()
            defer { try? store.removeAll() }
            let ready = ready
            let model = EvSimulationModel()
            let api = Preview()
            var changes = 0
            let persistence = EvSimulationModel.Persistence(store: store, now: { date }, onChange: { changes += 1 })
            await model.open(ready, selected: true, scope: scope, api: api, persistence: persistence)
            await model.fetch("charge-0", ready: ready, api: api, refresh: {})?.value
            model.use(try #require(model.moves.first), ready: ready)
            #expect(changes == 1)
            let other = SolarForecastSiteScope(accountScopeID: "other", siteID: scope.siteID)
            await model.open(ready, selected: true, scope: other, api: api, persistence: persistence)
            #expect(model.chosen == nil)
            await model.open(ready, selected: false, scope: scope, api: api, persistence: persistence)
            #expect(model.chosen == nil)
            await model.open(ready, selected: true, scope: scope, api: api, persistence: persistence)
            #expect(model.chosen != nil)
            #expect(try store.choices(for: other).isEmpty)
        }
    }
#endif
