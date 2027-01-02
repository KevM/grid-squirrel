import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

/// A sleep the test releases one tick at a time; each tick moves the clock by the slept interval.
@MainActor
final class ProgressTicker {
    let clock: SolarTestClock
    private(set) var sleeps: [TimeInterval] = []
    private var released = 0
    private var waiters: [CheckedContinuation<Void, any Error>] = []

    init(clock: SolarTestClock) { self.clock = clock }

    func tick() {
        if let next = waiters.first {
            waiters.removeFirst()
            next.resume()
        } else {
            released += 1
        }
    }

    func sleep(_ interval: TimeInterval) async throws {
        sleeps.append(interval)
        if released > 0 {
            released -= 1
        } else {
            try await withTaskCancellationHandler {
                try await withCheckedThrowingContinuation { continuation in
                    waiters.append(continuation)
                }
            } onCancel: {
                Task { @MainActor in self.cancelAll() }
            }
        }
        clock.advance(interval)
    }

    private func cancelAll() {
        let pending = waiters
        waiters.removeAll()
        for waiter in pending { waiter.resume(throwing: CancellationError()) }
    }
}
