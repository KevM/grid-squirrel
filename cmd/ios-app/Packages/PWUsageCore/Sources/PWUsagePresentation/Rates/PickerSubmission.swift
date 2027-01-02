import Foundation
import Observation

/// Country, utility and plan pickers allow a single submission. A successful save is
/// terminal, including when the sheet is waiting for the dismissal animation.
@MainActor
@Observable
final class PickerSubmission<Outcome> {
    private enum Phase {
        case ready
        case saving(String?)
        case confirming(String)
        case finished(String?, Outcome)
        case failed(String)
    }

    private var phase: Phase = .ready
    private let confirmationHold: Duration?
    @ObservationIgnored var sleep: (Duration) async throws -> Void = { try await Task.sleep(for: $0) }

    init(confirmationHold: Duration? = nil) {
        self.confirmationHold = confirmationHold
    }

    var choice: PickerChoice? {
        switch phase {
        case .saving(let id): id.map(PickerChoice.saving)
        case .confirming(let id): .saved(id)
        case .finished(let id, _): id.map(PickerChoice.saved)
        case .ready, .failed: nil
        }
    }

    var isSaving: Bool {
        switch phase {
        case .saving, .confirming: true
        case .ready, .failed, .finished: false
        }
    }

    var canSubmit: Bool { !isSaving && !isDone }

    var outcome: Outcome? {
        if case .finished(_, let result) = phase { return result }
        return nil
    }

    var isDone: Bool {
        if case .finished = phase { return true }
        return false
    }

    var errorMessage: String? {
        if case .failed(let message) = phase { return message }
        return nil
    }

    func submit(
        id: String?, failureMessage: String? = nil,
        save: @MainActor () async throws -> Outcome
    ) async {
        guard canSubmit else { return }
        phase = .saving(id)
        do {
            let result = try await save()
            if let id, let confirmationHold {
                phase = .confirming(id)
                // A cancelled animation cannot undo the completed write.
                try? await sleep(confirmationHold)
            }
            phase = .finished(id, result)
        } catch is CancellationError {
            phase = .ready
        } catch {
            phase = .failed(failureMessage ?? error.localizedDescription)
        }
    }
}
