import Foundation

/// One queue per Live Activity. A rotation waits for any request already sent,
/// then supersedes its retries. Sign-out waits for the tail before unregistering.
@MainActor
final class BatteryHoldRegistrationQueue {
    enum Outcome {
        case retry
        case finished
    }

    private var latestToken: Data?
    private var revision = 0
    private(set) var pending: Task<Void, Never>?

    func enqueue(
        _ token: Data,
        sleep: @escaping @Sendable (Duration) async throws -> Void,
        exhausted: @escaping @MainActor () -> Void,
        attempt: @escaping @MainActor () async -> Outcome
    ) {
        guard latestToken != token else { return }
        latestToken = token
        revision += 1
        let ticket = revision
        let previous = pending
        pending = Task {
            await withTaskCancellationHandler {
                await previous?.value
            } onCancel: {
                previous?.cancel()
            }
            guard !Task.isCancelled, ticket == revision else { return }
            guard await attempt() == .retry else { return }
            for delay in [Duration.seconds(2), .seconds(10), .seconds(30)] {
                guard !Task.isCancelled, ticket == revision else { return }
                do { try await sleep(delay) } catch { return }
                guard !Task.isCancelled, ticket == revision else { return }
                guard await attempt() == .retry else { return }
            }
            // An older failure must not clear a rotation received during the final request.
            guard !Task.isCancelled, ticket == revision else { return }
            latestToken = nil
            exhausted()
        }
    }
}
