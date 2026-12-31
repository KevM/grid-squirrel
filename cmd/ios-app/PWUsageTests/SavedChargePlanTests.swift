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

        @Test("Only Save persists and a fresh forecast resolves the chosen time with a new gap ID")
        func saveAndRestore() async throws {
            let store = EvPlanFixtures.makeStore()
            defer { try? store.removeAll() }
            let model = EvSimulationModel()
            let api = Preview()
            let ready = ready
            await model.fetch("charge-0", ready: ready, api: api, refresh: {})?.value
            model.use(try #require(model.moves.first), ready: ready)
            #expect(model.hasChanges && !model.isSaved)
            #expect(try store.choices(for: scope).isEmpty)
            try model.save(ready, store: store, scope: scope, now: date, restore: false)
            #expect(model.isSaved && !model.hasChanges)
            let saved = try #require(try store.choices(for: scope)["car"])
            let encoded = try #require(String(data: try JSONEncoder().encode(saved), encoding: .utf8))
            for field in ["gapKey", "sessionKey", "previewToken", "tripId", "latitude", "original-gap"] {
                #expect(!encoded.contains(field))
            }
            let other = SolarForecastSiteScope(accountScopeID: "another", siteID: scope.siteID)
            #expect(try store.choices(for: other).isEmpty)
            #expect(throws: EvSimulationModel.SaveError.expired) {
                try model.save(ready, store: store, scope: other, now: date, restore: true)
            }
            #expect(try store.choices(for: scope)["car"] == saved)
            let reopened = EvSimulationModel()
            api.gap = "new-gap"
            try await reopened.resume(saved, ready: ready, api: api, now: { date })
            #expect(reopened.state.edits.first?.gapKey == "new-gap")
            #expect(reopened.display(ready).sessions.first?.charge.startAt == TimelineExample.time(0, 16))
            let answer = SmartShiftAnswer(headline: "Tonight")
            #expect(reopened.timelineAnswer(answer, ready: ready).barHeadline == "Charge moved · Saved")
            try reopened.save(ready, store: store, scope: scope, now: date, restore: true)
            #expect(try store.choices(for: scope).isEmpty)
            #expect(reopened.display(ready) == ready.wire)
        }

        @Test("A saved skip survives reopening and an unsaved move leaves it intact")
        func savedSkip() async throws {
            let ready = ready
            let store = EvPlanFixtures.makeStore()
            defer { try? store.removeAll() }
            let model = EvSimulationModel()
            let api = Preview()
            await model.fetch("charge-0", ready: ready, api: api, refresh: {})?.value
            model.use(try #require(model.options.first), ready: ready)
            try model.save(ready, store: store, scope: scope, now: date, restore: false)
            let saved = try #require(try store.choices(for: scope)["car"])
            model.reset()
            try await model.resume(saved, ready: ready, api: api, now: { date })
            #expect(model.isSaved && model.skippedPoints["charge-0"] != nil)
            #expect(model.display(ready).sessions.map(\.key) == ["charge-1"])
            await model.fetch("charge-0", ready: ready, api: api, refresh: {})?.value
            model.use(try #require(model.moves.first), ready: ready)
            #expect(model.hasChanges)
            #expect(model.skippedPoints.isEmpty)
            model.reset()
            #expect(try store.choices(for: scope)["car"] == saved)
            try store.markLocationPending(for: scope)
            #expect(try store.choices(for: scope).isEmpty)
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
            func sync() async throws {
                let sessions = try store.reminderSessions(for: scope, forecast: forecast, now: date)
                _ = await scheduler.sync(siteID: scope.siteID, forecast: forecast, now: date, savedSessions: sessions)
            }
            try await sync()
            let original = try #require(center.addedRequests.last)
            await model.fetch("charge-0", ready: ready, api: Preview(), refresh: {})?.value
            model.use(try #require(model.moves.first), ready: ready)
            try model.save(ready, store: store, scope: scope, now: date, restore: false)
            try await sync()
            #expect(center.addedRequests.count == 2)
            #expect(center.addedRequests.last?.content.body != original.content.body)
            await model.fetch("charge-0", ready: ready, api: Preview(), refresh: {})?.value
            model.use(try #require(model.options.first), ready: ready)
            try model.save(ready, store: store, scope: scope, now: date, restore: false)
            try await sync()
            #expect(center.pendingIDs.isEmpty)
            try model.save(ready, store: store, scope: scope, now: date, restore: true)
            try await sync()
            #expect(center.addedRequests.last?.content.body == original.content.body)
        }
    }
#endif
