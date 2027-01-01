import Foundation
import PWUsageCore

/// One foreground loop. The first tick can use a fresh cache entry. Subsequent
/// ticks always revalidate, and a settled setup needs no further wakeups.
@MainActor
final class SolarSetupWatch {
    private let sleep: (TimeInterval) async throws -> Void
    private var loop: Task<Void, Never>?
    private var generation = 0

    init(sleep: @escaping (TimeInterval) async throws -> Void) {
        self.sleep = sleep
    }

    func start(maxAge: TimeInterval, tick: @escaping @MainActor (TimeInterval) async -> Bool) {
        guard loop == nil else { return }
        generation += 1
        let ticket = generation
        loop = Task { [weak self, sleep] in
            defer { if self?.generation == ticket { self?.loop = nil } }
            var age = maxAge
            while !Task.isCancelled, self?.generation == ticket {
                guard await tick(age), !Task.isCancelled, self?.generation == ticket else { return }
                do { try await sleep(30) } catch { return }
                age = 0
            }
        }
    }

    func stop() {
        generation += 1
        loop?.cancel()
        loop = nil
    }
}

/// The local throttle and the server's next-attempt time both apply. Reserve
/// the slot before issuing the request so reappearing views share the limit.
struct SolarSetupNudgeSchedule {
    private var allowedAt = Date.distantPast

    mutating func reserve(
        phase: ServerSolarPresentation.Phase, nextAttempt: Date?, now: Date
    ) -> Bool {
        guard phase == .loading || phase == .waiting,
              now >= allowedAt, now >= (nextAttempt ?? .distantPast) else { return false }
        allowedAt = now.addingTimeInterval(60)
        return true
    }

    mutating func rateLimited(for interval: TimeInterval, at received: Date) {
        allowedAt = max(allowedAt, received.addingTimeInterval(interval))
    }
}
