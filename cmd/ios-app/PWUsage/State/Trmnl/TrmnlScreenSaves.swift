import Foundation
import Observation
import PWUsageCore

/// One writer per editor. Every acknowledgement belongs to the exact snapshot
/// sent, even if the user changes or undoes the draft while the request runs.
@MainActor
@Observable
final class TrmnlScreenSaves {
    enum Status: Equatable {
        case idle
        case saving
        case saved
        case failed
    }

    private(set) var status = Status.idle
    private var acknowledged: [TrmnlManagedScreen] = []
    private var draft: [TrmnlManagedScreen] = []
    @ObservationIgnored private var pending: Task<Void, Never>?
    @ObservationIgnored private var writer: Task<Bool, Never>?
    private var invalidated = false
    private let delay: Duration
    private let sleep: TrmnlScreensEditorModel.Sleep
    private let write: @MainActor ([TrmnlManagedScreen]) async throws -> Void

    init(
        delay: Duration,
        sleep: @escaping TrmnlScreensEditorModel.Sleep,
        write: @escaping @MainActor ([TrmnlManagedScreen]) async throws -> Void
    ) {
        self.delay = delay
        self.sleep = sleep
        self.write = write
    }

    var hasChanges: Bool { draft != acknowledged }
    var needsRetention: Bool { hasChanges || writer != nil }

    /// Removal can race an acknowledged write. Stop any later snapshots going to the old installation.
    func invalidate() {
        invalidated = true
        pending?.cancel()
        writer?.cancel()
    }

    func loaded(_ screens: [TrmnlManagedScreen]) {
        pending?.cancel()
        acknowledged = screens
        draft = screens
        status = .idle
    }

    func stage(_ screens: [TrmnlManagedScreen], immediately: Bool) {
        guard !invalidated else { return }
        draft = screens
        pending?.cancel()
        status = writer == nil ? .idle : .saving
        pending = Task {
            if !immediately {
                try? await sleep(delay)
            }
            guard !Task.isCancelled else { return }
            _ = await save()
        }
    }

    func flush() async -> Bool {
        pending?.cancel()
        return await save()
    }

    func save() async -> Bool {
        guard !invalidated else { return false }
        if let writer { return await writer.value }
        guard hasChanges else { return true }
        let run = Task { await drain() }
        writer = run
        return await run.value
    }

    private func drain() async -> Bool {
        defer { writer = nil }
        while hasChanges {
            guard !invalidated else { return false }
            let sending = draft
            status = .saving
            do {
                try await write(sending)
                guard !invalidated else { return false }
                acknowledged = sending
            } catch {
                status = .failed
                return false
            }
        }
        status = .saved
        return true
    }
}
