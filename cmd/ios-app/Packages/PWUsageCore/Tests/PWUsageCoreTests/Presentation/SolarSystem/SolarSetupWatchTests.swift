import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

@MainActor
@Suite("Solar setup watch policy")
struct SolarSetupWatchTests {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)

    @Test("Only loading and waiting request work", arguments: [
        ServerSolarPresentation.Phase.loading, .waiting, .needsLocation, .needsReconnect,
        .foundImproving, .foundFinal, .unavailable, .unknown
    ])
    func phases(_ phase: ServerSolarPresentation.Phase) {
        var schedule = SolarSetupNudgeSchedule()
        let permitted = schedule.reserve(phase: phase, nextAttempt: nil, now: now)
        #expect(permitted == (phase == .loading || phase == .waiting))
    }

    @Test("A later server attempt wins over the local minute")
    func nextAttempt() {
        var schedule = SolarSetupNudgeSchedule()
        let later = now.addingTimeInterval(90)
        let early = schedule.reserve(phase: .waiting, nextAttempt: later, now: now)
        let due = schedule.reserve(phase: .waiting, nextAttempt: later, now: later)
        let duplicate = schedule.reserve(phase: .loading, nextAttempt: nil, now: later)
        #expect(!early)
        #expect(due)
        #expect(!duplicate)
    }

    @Test("Retry-After starts when the answer arrives, and never shortens the local throttle",
          arguments: [5.0, 120.0])
    func throttle(wait: TimeInterval) {
        var schedule = SolarSetupNudgeSchedule()
        _ = schedule.reserve(phase: .loading, nextAttempt: nil, now: now)
        let received = now.addingTimeInterval(15)
        schedule.rateLimited(for: wait, at: received)
        let due = now.addingTimeInterval(max(60, 15 + wait))
        let early = schedule.reserve(phase: .loading, nextAttempt: nil, now: due.addingTimeInterval(-1))
        let allowed = schedule.reserve(phase: .loading, nextAttempt: nil, now: due)
        #expect(!early)
        #expect(allowed)
    }

    @Test("Repeated starts share one initial read, then revalidate without the cache age")
    func repeatedStarts() async throws {
        let ticker = ProgressTicker(clock: SolarTestClock(now))
        let watch = SolarSetupWatch(sleep: ticker.sleep)
        defer { watch.stop() }
        var ages: [TimeInterval] = []
        watch.start(maxAge: 300) { age in
            ages.append(age)
            return ages.count < 2
        }
        watch.start(maxAge: 300) { _ in
            Issue.record("Unexpected second watch")
            return false
        }
        try await eventually { ticker.sleeps.count == 1 }
        ticker.tick()
        try await eventually { ages.count == 2 }
        #expect(ages == [300, 0])
        #expect(ticker.sleeps == [30])
    }

    @Test("Stopping before the first turn skips the request")
    func stopped() async throws {
        let watch = SolarSetupWatch(sleep: { _ in throw CancellationError() })
        var reads: [TimeInterval] = []
        watch.start(maxAge: 100) { age in
            reads.append(age)
            return false
        }
        watch.stop()
        watch.start(maxAge: 200) { age in
            reads.append(age)
            return false
        }
        try await eventually { !reads.isEmpty }
        #expect(reads == [200])
    }
}
