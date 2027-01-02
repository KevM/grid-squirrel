import Foundation

/// Keeps one polling loop for a loading site. The task holds the model only
/// during a read, not through the 90-second wait between reads.
@MainActor
final class FullHistoryPoller {
    private let sleep: @Sendable (Duration) async throws -> Void
    private var task: Task<Void, Never>?
    private var generation = 0

    init(sleep: @escaping @Sendable (Duration) async throws -> Void) {
        self.sleep = sleep
    }

    func start(interval: Duration, read: @escaping @MainActor () async -> Bool) {
        guard task == nil else { return }
        generation += 1
        let ticket = generation
        task = Task { [weak self, sleep] in
            defer {
                if self?.generation == ticket { self?.task = nil }
            }
            while !Task.isCancelled, self?.generation == ticket {
                do { try await sleep(interval) } catch { return }
                guard !Task.isCancelled, self?.generation == ticket, await read() else { return }
            }
        }
    }

    func stop() {
        generation += 1
        task?.cancel()
        task = nil
    }

    func settled() async {
        await task?.value
    }
}
