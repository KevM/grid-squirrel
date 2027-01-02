import Foundation
import Observation
import PWUsageCore

/// The server calls a rate plan change goes through: a review first, then applying that review.
struct RatePlanSelectionActions: Sendable {
    var preview: @MainActor (TariffSelectionRequest) async throws -> TariffSelectionPreviewResponse
    var commit: @MainActor (TariffSelectionCommit) async throws -> TariffSelectionCommitResponse
}

/// One review of one exact request. Nothing changes until the owner acknowledges the review and
/// applies it; verifying against a bill is a separate choice that starts unchecked. A change to
/// the request needs a new model, so an edit after review always means a fresh review.
@MainActor
@Observable
final class RatePlanReviewModel {
    typealias Session = RatePlanReviewSession<
        TariffSelectionRequest, TariffSelectionPreviewResponse, TariffSelectionCommitResponse
    >

    let session: Session
    private let actions: RatePlanSelectionActions

    init(request: TariffSelectionRequest, actions: RatePlanSelectionActions) {
        session = Session(input: request)
        self.actions = actions
    }

    var request: TariffSelectionRequest { session.input }
    var phase: Session.Phase { session.phase }
    var preview: TariffSelectionPreviewResponse? { session.preview }
    var applyError: String? { session.applyError }
    var isRefreshedAfterConflict: Bool { session.isRefreshedAfterConflict }

    var isRestoration: Bool {
        if case .restoreTesla = request.candidate { return true }
        return false
    }

    var canVerifyAgainstBill: Bool {
        if request.scope == .reference, request.effectiveTo == nil, case .publicPlan = request.candidate {
            return false
        }
        return true
    }

    /// A restoration with no saved Tesla original in range has nothing to apply.
    func confirmationFooter(_ preview: TariffSelectionPreviewResponse) -> (text: String, isError: Bool) {
        if let applyError { return (applyError, true) }
        if isRestoration, !preview.restoration.canApplyRestoration {
            return ("There’s no saved Tesla plan to restore for these dates.", false)
        }
        return ("Applying saves this change in \(Brand.name) only.", false)
    }

    var canApply: Bool {
        guard session.canApply, let preview else { return false }
        return !isRestoration || preview.restoration.canApplyRestoration
    }

    func load() async {
        await session.load(actions.preview)
    }

    @discardableResult
    func apply() async -> Bool {
        guard canApply else { return false }
        return await session.apply(
            replacement: { error in
                guard case RatePlanSelectionError.reviewStale(let fresh) = error else { return nil }
                return fresh
            },
            commit: { request, preview, verified in
                try await actions.commit(TariffSelectionCommit(
                    request: request, expectedReviewHash: preview.reviewHash,
                    verifiedAgainstBill: canVerifyAgainstBill && verified
                ))
            }
        )
    }
}
