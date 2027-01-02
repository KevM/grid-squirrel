import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

@MainActor
@Suite("Solar setup progress")
struct SolarSetupProgressModelTests {
    let scope = SolarForecastSiteScope(accountScopeID: "acct", siteID: "3f2b8c1e-5a47-4d0e-9b6a-1c2d3e4f5a6b")
    private let directory = FileManager.default.temporaryDirectory
        .appendingPathComponent("solar-progress-\(UUID().uuidString)", isDirectory: true)
    let clock = SolarTestClock(Date(timeIntervalSince1970: 1_800_000_000))

    func make(_ api: FakeSolarSetupAPI) -> (SolarSetupProgressModel, ProgressTicker) {
        let clock = clock
        let records = ServerSolarLayoutRecords(
            api: api, cache: ServerSolarSystemCache(directory: directory),
            environment: .init(
                activeAccountScopeID: { "acct" },
                calendar: Calendar(identifier: .gregorian), now: { clock.now }))
        let ticker = ProgressTicker(clock: clock)
        let model = SolarSetupProgressModel(
            records: records, api: api, now: { clock.now }, sleep: { try await ticker.sleep($0) })
        return (model, ticker)
    }

    /// An active onboarding with nothing found yet, in `phase`.
    private func loading(phase: String = "loading", nextAttemptAt: Date? = nil) throws -> SolarSystemFetch {
        try ServerProgressFixture.fetch { root in
            ServerProgressFixture.dropLayout(&root)
            ServerProgressFixture.set(&root, "presentation", "phase", phase)
            ServerProgressFixture.set(
                &root, "onboarding", "nextAttemptAt",
                nextAttemptAt.map(ServerProgressFixture.timestamp) ?? NSNull())
        }
    }

    /// Activates, waits for the first read, then watches until the loop sleeps.
    func watch(_ model: SolarSetupProgressModel, _ ticker: ProgressTicker, api: FakeSolarSetupAPI)
        async throws {
        await model.activate(scope: scope).value
        try #require(model.status != nil)
        #expect(await api.count("fetch") == 1)
        model.setWatching(true)
        try await eventually { ticker.sleeps.count == 1 }
    }

    /// Releases one tick and waits until the loop sleeps again.
    func tick(_ ticker: ProgressTicker) async throws {
        let sleeps = ticker.sleeps.count
        ticker.tick()
        try await eventually { ticker.sleeps.count == sleeps + 1 }
    }

    @Test func refreshesEvery30sWhileWatchingActive() async throws {
        let api = FakeSolarSetupAPI(next: try loading(phase: "foundImproving"))
        let (model, ticker) = make(api)
        try await watch(model, ticker, api: api)
        for expected in 2 ... 4 {
            try await tick(ticker)
            #expect(await api.count("fetch") == expected)
        }
        #expect(ticker.sleeps.allSatisfy { $0 == 30 })
        #expect(await api.lastEtag == "\"v1\"")
        model.stop()
    }

    @Test func aFailedFirstReadWithNothingCachedKeepsTryingWhileWatched() async throws {
        let api = FakeSolarSetupAPI(next: try loading())
        await api.setFailsFetch(true)
        let (model, ticker) = make(api)
        model.activate(scope: scope)
        model.setWatching(true)
        try await eventually { ticker.sleeps.count == 1 }
        #expect(model.status == nil)
        await api.setFailsFetch(false)
        ticker.tick()
        try await eventually { model.status != nil }
        model.stop()
    }

    @Test func noLoopWhenNotWatching() async throws {
        let api = FakeSolarSetupAPI(next: try loading())
        let (model, ticker) = make(api)
        await model.activate(scope: scope).value
        try #require(model.status != nil)
        try await staysTrue { ticker.sleeps.isEmpty }
        #expect(await api.count("fetch") == 1)
        #expect(await api.count("nudge") == 0)
        // A fresh copy is not read again within five minutes.
        await model.activate(scope: scope).value
        try await staysTrue { ticker.sleeps.isEmpty }
        #expect(await api.count("fetch") == 1)
        model.stop()
    }

    @Test func stoppingWatchingEndsTheLoop() async throws {
        let api = FakeSolarSetupAPI(next: try loading())
        let (model, ticker) = make(api)
        try await watch(model, ticker, api: api)
        model.setWatching(false)
        ticker.tick()
        try await staysTrue { ticker.sleeps.count == 1 }
        #expect(await api.count("fetch") == 1)
        model.stop()
    }

    @Test func nudgesAtMostOncePerMinute() async throws {
        let api = FakeSolarSetupAPI(next: try loading())
        let (model, ticker) = make(api)
        try await watch(model, ticker, api: api)
        #expect(await api.count("nudge") == 1)
        try await tick(ticker) // 30 s
        #expect(await api.count("nudge") == 1)
        try await tick(ticker) // 60 s
        #expect(await api.count("nudge") == 2)
        try await tick(ticker) // 90 s
        #expect(await api.count("nudge") == 2)
        model.stop()
    }

    @Test func rateLimitedNudgeWaitsRetryAfter() async throws {
        let api = FakeSolarSetupAPI(next: try loading(phase: "waiting"))
        await api.setNudgeAnswers([.rateLimited(retryAfter: 120)])
        let (model, ticker) = make(api)
        try await watch(model, ticker, api: api)
        #expect(await api.count("nudge") == 1)
        for _ in 1 ... 3 { try await tick(ticker) } // 30, 60, 90 s
        #expect(await api.count("nudge") == 1)
        try await tick(ticker) // 120 s
        #expect(await api.count("nudge") == 2)
        model.stop()
    }

    @Test func noNudgeBeforeTheServersNextAttempt() async throws {
        let api = FakeSolarSetupAPI(next: try loading(nextAttemptAt: clock.now.addingTimeInterval(45)))
        let (model, ticker) = make(api)
        try await watch(model, ticker, api: api)
        try await tick(ticker) // 30 s
        #expect(await api.count("nudge") == 0)
        try await tick(ticker) // 60 s: the attempt time has passed
        #expect(await api.count("nudge") == 1)
        model.stop()
    }

    @Test func keepsReadingWhileStartingSoonWithNoOnboardingRowYet() async throws {
        let startingSoon = try ServerProgressFixture.fetch { root in
            ServerProgressFixture.dropLayout(&root)
            ServerProgressFixture.set(&root, "presentation", "phase", "waiting")
            ServerProgressFixture.set(&root, "presentation", "isOnboardingActive", false)
        }
        let api = FakeSolarSetupAPI(next: startingSoon)
        let (model, ticker) = make(api)
        try await watch(model, ticker, api: api)
        #expect(await api.count("nudge") == 1)
        try await tick(ticker) // 30 s: read again, inside the nudge floor
        #expect(await api.count("fetch") == 2)
        #expect(await api.count("nudge") == 1)
        try await tick(ticker) // 60 s: nudged again
        #expect(await api.count("nudge") == 2)
        model.stop()
    }

    @Test func noNudgeWhenFound() async throws {
        let api = FakeSolarSetupAPI(next: try ServerProgressFixture.fetch())
        let (model, ticker) = make(api)
        try await watch(model, ticker, api: api)
        for _ in 1 ... 3 { try await tick(ticker) }
        #expect(await api.count("nudge") == 0)
        model.stop()
    }

    @Test func restartCallsServer() async throws {
        let api = FakeSolarSetupAPI(next: try loading())
        let (model, _) = make(api)
        await model.activate(scope: scope).value
        try #require(model.status != nil)
        model.restart()
        try await eventuallyAsync { await api.count("restart") == 1 }
        model.stop()
    }

    @Test func stoppingClearsTheStatusAndASiteChangeDropsTheOldOne() async throws {
        let api = FakeSolarSetupAPI(next: try loading())
        let (model, _) = make(api)
        await model.activate(scope: scope).value
        try #require(model.status?.scope == scope)
        let other = SolarForecastSiteScope(accountScopeID: "acct", siteID: "other")
        let nextRead = model.activate(scope: other)
        #expect(model.status == nil)
        await nextRead.value
        #expect(model.status?.scope == other)
        model.stop()
        #expect(model.status == nil)
    }
}
