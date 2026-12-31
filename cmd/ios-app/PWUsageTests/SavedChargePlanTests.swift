#if DEBUG
    import Foundation
    @testable import PWUsage
    import PWUsageCore
    import Testing
    import UserNotifications

    @MainActor
    @Suite("Saved Smart Shift charges")
    struct SavedChargePlanTests {
        private let scope = SolarForecastSiteScope(accountScopeID: "owner", siteID: "demo")
        private let date = TimelineExample.now.addingTimeInterval(6 * 3600)

        private final class Preview: EvPreviewAPI {
            var gap = "original-gap"
            var offersMove = true

            func preview(site _: String, baseline: EvTimeline, focus: String,
                         edits _: [EvChargeEdit]) async throws -> EvChargePreview {
                var choices = [(EvChargeEdit(sessionKey: focus), TimelineExample.skipped.ready.wire)]
                if offersMove {
                    choices.append((EvChargeEdit(sessionKey: focus, gapKey: gap), TimelineExample.moved.ready.wire))
                }
                return EvChargePreview(sample: baseline, alternatives: choices)
            }
        }

        private var ready: EvTimelineModel.Ready {
            let sample = TimelineExample.busy.ready
            let request = EvTimelineModel.Request(site: scope.siteID, account: scope.accountScopeID,
                                                  generation: 1, location: 0, forecast: "sample", zone: "GMT",
                                                  plan: sample.request.plan, trips: [])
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

        @Test("A move replaces the reminder and a skip removes the original reminder")
        func reminders() async throws {
            let ready = ready
            let store = EvPlanFixtures.makeStore()
            defer { try? store.removeAll() }
            let center = SpyNotificationCenter()
            let suite = UUID().uuidString
            let defaults = try #require(UserDefaults(suiteName: suite))
            defer { defaults.removePersistentDomain(forName: suite) }
            let scheduler = EvChargeNotificationScheduler(center: center, userDefaults: defaults)
            let forecast = EvPlanFixtures.forecast(siteID: scope.siteID, vehicles: [ready.request.plan])
            let model = EvSimulationModel()
            model.persistChanges(store: store, scope: scope, now: { date }, onChange: {})
            func sync() async throws {
                let sessions = try store.reminderSessions(for: scope, forecast: forecast, now: date)
                _ = await scheduler.sync(siteID: scope.siteID, forecast: forecast, now: date, savedSessions: sessions)
            }
            try await sync()
            let original = try #require(center.addedRequests.last)
            await model.fetch("charge-0", ready: ready, api: Preview(), refresh: {})?.value
            model.use(try #require(model.moves.first), ready: ready)
            try await sync()
            // A rejected trip write restores the same editor without a new forecast.
            model.tripWriteBegan()
            #expect(model.display(ready) != ready.wire)
            #expect(model.state.edits.count == 1)
            var payload = try #require(JSONSerialization.jsonObject(
                with: JSONEncoder().encode(ready.request.plan)) as? [String: Any])
            payload["availabilityRevision"] = "new-absence"
            let data = try JSONSerialization.data(withJSONObject: payload)
            let changed = try JSONDecoder().decode(EvVehicleChargePlan.self, from: data)
            let refreshed = EvPlanFixtures.forecast(siteID: scope.siteID, vehicles: [changed])
            #expect(try store.reminderSessions(for: scope, forecast: refreshed, now: date).isEmpty)
            #expect(center.addedRequests.count == 2)
            #expect(center.addedRequests.last?.content.body != original.content.body)
            await model.fetch("charge-0", ready: ready, api: Preview(), refresh: {})?.value
            model.use(try #require(model.options.first), ready: ready)
            try await sync()
            #expect(center.pendingIDs.isEmpty)
            model.restoreRecommendation(ready)
            try await sync()
            #expect(center.addedRequests.last?.content.body == original.content.body)
        }
    }
#endif
