import Foundation
import Observation

/// Consent belongs to one server preview of one input. Selection and AI handoff use different
/// request types but must follow the same rules when the timeline changes under a review.
@Observable
@MainActor
final class RatePlanReviewSession<Input, Preview: Equatable, Receipt: Equatable> {
    enum Phase: Equatable {
        case loading
        case reviewing(Preview)
        case failed(String)
        case applying(Preview)
        case applied(Receipt)
    }

    let input: Input
    private(set) var phase: Phase = .loading
    private(set) var applyError: String?
    private(set) var isRefreshedAfterConflict = false
    var isAcknowledged = false
    var isVerifiedAgainstBill = false

    init(input: Input, preview: Preview? = nil) {
        self.input = input
        if let preview { phase = .reviewing(preview) }
    }

    var preview: Preview? {
        switch phase {
        case .reviewing(let preview), .applying(let preview): preview
        case .loading, .failed, .applied: nil
        }
    }

    var isApplying: Bool {
        if case .applying = phase { return true }
        return false
    }

    var canApply: Bool {
        guard case .reviewing = phase else { return false }
        return isAcknowledged
    }

    func load(_ fetch: @MainActor (Input) async throws -> Preview) async {
        switch phase {
        case .applying, .applied: return
        case .loading, .failed, .reviewing: break
        }
        phase = .loading
        resetConfirmation(afterConflict: false)
        do {
            let loaded = try await fetch(input)
            guard !Task.isCancelled, case .loading = phase else { return }
            phase = .reviewing(loaded)
        } catch is CancellationError {
            return
        } catch {
            guard !Task.isCancelled, case .loading = phase else { return }
            phase = .failed(error.localizedDescription)
        }
    }

    /// A failed write can be retried against the same details. A conflict supplies a new
    /// preview and requires a new explicit confirmation, without an automatic write.
    func apply(
        replacement: (any Error) -> Preview?,
        commit: @MainActor (Input, Preview, Bool) async throws -> Receipt
    ) async -> Bool {
        guard canApply, case .reviewing(let original) = phase else { return false }
        applyError = nil
        phase = .applying(original)
        do {
            phase = .applied(try await commit(input, original, isVerifiedAgainstBill))
            return true
        } catch {
            if let fresh = replacement(error) {
                resetConfirmation(afterConflict: true)
                phase = .reviewing(fresh)
            } else {
                phase = .reviewing(original)
                if !(error is CancellationError) { applyError = error.localizedDescription }
            }
            return false
        }
    }

    private func resetConfirmation(afterConflict: Bool) {
        isAcknowledged = false
        isVerifiedAgainstBill = false
        applyError = nil
        isRefreshedAfterConflict = afterConflict
    }
}
