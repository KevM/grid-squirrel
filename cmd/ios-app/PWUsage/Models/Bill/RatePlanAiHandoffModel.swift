import Foundation
import Observation
import PWUsageCore

struct RatePlanAiHandoffActions: Sendable {
    var exportMarkdown: @MainActor () async throws -> TariffAiHandoffExportResponse
    var preview: @MainActor (String) async throws -> TariffAiHandoffPreviewResponse
    var commit: @MainActor (TariffAiHandoffCommitRequest) async throws -> TariffAiHandoffCommitResponse
}

@MainActor
@Observable
final class RatePlanAiHandoffModel {
    typealias Session = RatePlanReviewSession<String, TariffAiHandoffPreviewResponse, TariffAiHandoffCommitResponse>

    private(set) var markdown: String?
    private(set) var isLoadingMarkdown = false
    private(set) var exportError: String?

    var rawInput = "" {
        didSet {
            guard rawInput != oldValue else { return }
            inputRevision += 1
            session = nil
            presentedPreview = nil
            previewError = nil
        }
    }

    private(set) var session: Session?
    var presentedPreview: TariffAiHandoffPreviewResponse?
    private(set) var isPreviewing = false
    private var previewError: String?
    private(set) var committedResponse: TariffAiHandoffCommitResponse?

    var preview: TariffAiHandoffPreviewResponse? { session?.preview }
    var isApplying: Bool { session?.isApplying == true }
    var reviewError: String? { previewError ?? session?.applyError }
    var isRefreshedAfterConflict: Bool { session?.isRefreshedAfterConflict == true }

    @ObservationIgnored private let actions: RatePlanAiHandoffActions
    @ObservationIgnored private var inputRevision = 0

    init(actions: RatePlanAiHandoffActions) {
        self.actions = actions
    }

    var canPreview: Bool {
        !isPreviewing && !isApplying && !rawInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    var canApply: Bool {
        !isPreviewing && session?.canApply == true && preview?.hasChanges == true
    }

    func loadMarkdownIfNeeded() async {
        guard markdown == nil, !isLoadingMarkdown else { return }
        await reloadMarkdown()
    }

    func reloadMarkdown() async {
        isLoadingMarkdown = true
        exportError = nil
        defer { isLoadingMarkdown = false }
        do {
            markdown = try await actions.exportMarkdown().markdown
        } catch is CancellationError {
            return
        } catch {
            exportError = error.localizedDescription
        }
    }

    func loadPreview() async {
        guard canPreview else { return }
        let cleanedJSON: String
        switch RatePlanAiHandoffInput.extractValidatedJSON(from: rawInput) {
        case .success(let json):
            cleanedJSON = json
        case .failure(let error):
            previewError = error.localizedDescription
            return
        }

        let requestRevision = inputRevision
        isPreviewing = true
        previewError = nil
        defer { isPreviewing = false }
        do {
            let loaded = try await actions.preview(cleanedJSON)
            guard inputRevision == requestRevision else { return }
            session = Session(input: cleanedJSON, preview: loaded)
            presentedPreview = loaded
        } catch is CancellationError {
            return
        } catch {
            guard inputRevision == requestRevision else { return }
            previewError = error.localizedDescription
        }
    }

    @discardableResult
    func apply() async -> Bool {
        guard canApply, let session else { return false }
        let applied = await session.apply(
            replacement: { error in
                guard case RatePlanSelectionError.aiHandoffReviewStale(let fresh) = error else { return nil }
                return fresh
            },
            commit: { input, preview, verified in
                try await actions.commit(TariffAiHandoffCommitRequest(
                    rawInput: input, expectedReviewHash: preview.reviewHash, verifiedAgainstBill: verified
                ))
            }
        )
        if applied, case .applied(let response) = session.phase {
            committedResponse = response
            presentedPreview = nil
            return true
        }
        if self.session === session, session.isRefreshedAfterConflict {
            presentedPreview = session.preview
        }
        return false
    }
}
