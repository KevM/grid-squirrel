import Foundation
import PWUsageCore
@testable import PWUsageHistory
@testable import PWUsagePresentation
import Testing

@MainActor
struct ChargeReminderSessionTests {
    private final class Scheduler: ChargeReminderScheduling {
        var prompt: CheckedContinuation<Bool, Never>?
        var synced: [String] = []
        var reads = 0
        var cleared = false

        func requestAuthorization() async -> Bool {
            await withCheckedContinuation { prompt = $0 }
        }

        func authorizationStatus() async -> Bool {
            reads += 1
            return false
        }

        func sync(siteID: String, forecast _: EvCalendarForecast, now _: Date,
                  savedSessions _: [String: [EvPlannedChargeSession]]) async -> Bool {
            synced.append(siteID)
            return true
        }

        func beginClearingPendingNotifications(for _: String) -> Task<Void, Never> { Task {} }

        func beginClearingNotifications() -> Task<Void, Never> {
            cleared = true
            return Task {}
        }
    }

    private typealias Reminders = ChargeReminderSession<EvPlanStore, Scheduler>

    @Test("A prompt answer cannot overwrite a later session or permission check",
          arguments: ["sign-out", "replace", "read"])
    func stalePrompt(action: String) async throws {
        let scheduler = Scheduler()
        let model = Reminders(scheduler: scheduler, status: false)
        let enable = Task { await model.enable() }
        defer { scheduler.prompt?.resume(returning: false) }
        try await eventually { scheduler.prompt != nil }
        switch action {
        case "sign-out":
            model.signOut()
            #expect(scheduler.cleared)
        case "replace":
            model.scheduler = Scheduler()
        default:
            await model.sync(siteID: "home", state: .waiting(saved: nil), scope: nil,
                             store: EvPlanFixtures.makeStore(), now: .now)
            #expect(scheduler.reads == 1)
        }
        scheduler.prompt?.resume(returning: true)
        scheduler.prompt = nil
        await enable.value
        #expect(!model.status)
    }

    @Test("Only a live forecast matching the selected home can replace reminders")
    func selectedHome() async {
        let scheduler = Scheduler()
        let model = Reminders(scheduler: scheduler, status: false)
        let store = EvPlanFixtures.makeStore()
        let forecast = EvPlanFixtures.forecast()
        let snapshot = EvPlanSnapshot(forecast: forecast, trips: [], savedAt: .now)
        await model.sync(siteID: "other", state: .loaded(forecast), scope: nil, store: store, now: .now)
        await model.sync(siteID: forecast.siteId, state: .failed(saved: snapshot), scope: nil, store: store, now: .now)
        #expect(scheduler.reads == 2)
        #expect(scheduler.synced.isEmpty)
        await model.sync(siteID: forecast.siteId, state: .loaded(forecast), scope: nil, store: store, now: .now)
        #expect(scheduler.synced == [forecast.siteId])
        #expect(model.status)
    }
}
