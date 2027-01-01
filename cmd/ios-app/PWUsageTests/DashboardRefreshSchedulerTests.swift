import Foundation
@testable import PWUsage
import Testing

@MainActor
struct DashboardRefreshSchedulerTests {
    @Test("A late completion cannot retire the replacement home's import")
    func lateCompletion() async throws {
        let scheduler = DashboardRefreshScheduler()
        let first = Gate()
        let second = Gate()
        let old = scheduler.start(.today) { await first.wait() }
        try await eventually { first.waiting }
        scheduler.reset()
        let replacement = scheduler.start(.today, importingHistory: true) { await second.wait() }
        try await eventually { second.waiting }
        first.open()
        await old.value
        #expect(old.isCancelled)
        #expect(scheduler[.today] == replacement)
        #expect(scheduler.importsHistory)
        #expect(scheduler.todayRequestsSent == 1)
        second.open()
        await replacement.value
        #expect(scheduler.summariesIdle)
        #expect(!scheduler.importsHistory)
    }

    @Test("Joining a bill does not move its history cutoff")
    func billHistoryCutoff() async throws {
        let scheduler = DashboardRefreshScheduler()
        let gate = Gate()
        let first = scheduler.start(.bill) { await gate.wait() }
        try await eventually { gate.waiting }
        scheduler.historyAdvanced()
        let joined = scheduler.start(.bill) { Issue.record("Duplicate bill request") }
        #expect(joined == first)
        #expect(scheduler.billAttempts == 1)
        #expect(scheduler.billPredatesHistory)
        gate.open()
        await joined.value
        await scheduler.start(.bill) {}.value
        #expect(!scheduler.billPredatesHistory)
        #expect(scheduler.billAttempts == 2)
    }

    @Test("A site switch before queued work starts prevents the old request")
    func queuedWorkIsDropped() async {
        let scheduler = DashboardRefreshScheduler()
        let power = scheduler.start(.power) { Issue.record("Stale power fetch") }
        let raise = scheduler.startRaise { Issue.record("Stale foreground refresh") }
        scheduler.beginPull()
        scheduler.reset()
        await power.value
        await raise.value
        #expect(scheduler.summariesIdle)
        #expect(scheduler[.power] == nil)
    }

    @Test("A completed poll satisfies another poll but a pull still needs an import")
    func overlappingRequests() async {
        let scheduler = DashboardRefreshScheduler()
        let start = scheduler.checkpoint()
        await scheduler.start(.today) {}.value
        #expect(!scheduler.needsToday(since: start, forceImport: false, historyChanged: false))
        #expect(scheduler.needsToday(since: start, forceImport: true, historyChanged: false))
        scheduler.historyAdvanced()
        #expect(!scheduler.needsToday(since: start, forceImport: true, historyChanged: true))
    }

    @Test("A stopped timer cannot remove the replacement timer")
    func timerRestart() async throws {
        let scheduler = DashboardRefreshScheduler()
        scheduler.startTimer(interval: .seconds(60)) { true }
        let old = try #require(scheduler.timer)
        scheduler.stopTimer()
        scheduler.startTimer(interval: .seconds(60)) { true }
        let current = try #require(scheduler.timer)
        await old.value
        #expect(scheduler.timer == current)
        scheduler.stopTimer()
        await current.value
    }

    @MainActor
    private final class Gate {
        private var continuation: CheckedContinuation<Void, Never>?
        var waiting: Bool { continuation != nil }

        func wait() async {
            await withCheckedContinuation { continuation = $0 }
        }

        func open() {
            continuation?.resume()
            continuation = nil
        }
    }
}
