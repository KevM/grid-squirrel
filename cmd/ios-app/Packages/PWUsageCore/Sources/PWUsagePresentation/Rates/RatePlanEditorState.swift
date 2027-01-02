import Foundation
import Observation
import PWUsageCore

@Observable
@MainActor
final class RatePlanEditorState {
    let mode: RatePlanEditorMode
    let currency: String
    var draft: RatePlanDraft {
        didSet { dropReviewIfStale() }
    }
    private let initialDraft: RatePlanDraft
    var path: [RatePlanEditorRoute]
    var isSaving = false
    var saveError: String?
    /// The review of the current draft; any edit to the plan or its dates discards it.
    private(set) var review: RatePlanReviewModel?
    /// Set when the server supports reviewed selections; Save then becomes Review.
    let selection: RatePlanSelectionActions?
    let scope: TariffSelectionScope

    private let onCreate: @MainActor (TariffPlanWriteRequest) async throws -> Void
    private let onUpdate: @MainActor (Int, TariffPlanPatchRequest) async throws -> Void

    init(
        mode: RatePlanEditorMode,
        timeZone: TimeZone,
        currency: String,
        takenNames: [String] = [],
        onCreate: @escaping @MainActor (TariffPlanWriteRequest) async throws -> Void = { _ in },
        onUpdate: @escaping @MainActor (Int, TariffPlanPatchRequest) async throws -> Void = { _, _ in },
        selection: RatePlanSelectionActions? = nil,
        scope: TariffSelectionScope = .actual
    ) {
        self.selection = selection
        self.scope = scope
        self.mode = mode
        self.currency = currency
        self.onCreate = onCreate
        self.onUpdate = onUpdate
        let named = mode.makeDraft(timeZone: timeZone, takenNames: takenNames)
        path = mode == .add ? [.seasons(isWizard: true)] : []
        draft = named
        initialDraft = named
    }

    var screenTitle: String {
        switch mode {
        case .add: "New Rate Plan"
        case .copy: "Customize Rate Plan"
        case .edit: "Edit Rate Plan"
        }
    }

    enum Dismissal { case blocked, confirmDiscard, dismiss }

    var dismissal: Dismissal {
        if isSaving { return .blocked }
        return hasUnsavedChanges ? .confirmDiscard : .dismiss
    }

    var problem: (title: String, message: String)? {
        if let saveError { return ("Couldn't Save", saveError) }
        return validationError.map { ("Needs Attention", $0) }
    }

    var impactMessage: String {
        selection != nil
            ? "Next, you’ll review exactly what changes before anything is saved."
            : "Historical energy days covered by these dates will update in the background after saving."
    }

    /// True once the user has changed anything, so a stray swipe cannot throw the work away.
    var hasUnsavedChanges: Bool { draft != initialDraft }

    nonisolated static let shortenedEditMessage = "To shorten this plan’s dates, use Edit Dates instead."

    private var submission: RatePlanEditorSubmission {
        RatePlanEditorSubmission(mode: mode, draft: draft, reviewScope: selection == nil ? nil : scope)
    }

    var validationError: String? { submission.problem }

    var canSubmit: Bool {
        guard !isSaving, validationError == nil else { return false }
        if case .edit = mode { return hasUnsavedChanges }
        return true
    }

    var canReview: Bool { selection != nil && canSubmit }

    func startReview() {
        guard canReview, let selection, case .review(let request) = submission else { return }
        if review?.request != request {
            review = RatePlanReviewModel(request: request, actions: selection)
        }
        if path.last != .review { path.append(.review) }
    }

    private func dropReviewIfStale() {
        guard let review, review.request != draft.selectionRequest(scope: scope) else { return }
        self.review = nil
        path.removeAll { $0 == .review }
    }

    func setSameScheduleAsWeekdays(_ enabled: Bool, seasonIndex: Int) {
        guard draft.seasons.indices.contains(seasonIndex) else { return }
        draft.seasons[seasonIndex].setSameScheduleAsWeekdays(enabled)
    }

    func updateRate(
        seasonIndex: Int,
        touName: TariffPeriodName,
        buyRateText: String? = nil,
        sellRateText: String? = nil
    ) {
        guard draft.seasons.indices.contains(seasonIndex) else { return }
        draft.seasons[seasonIndex].updateRate(touName, buy: buyRateText, sell: sellRateText)
    }

    func save() async -> Bool {
        guard !isSaving else { return false }
        saveError = nil
        isSaving = true
        defer { isSaving = false }
        do {
            switch submission {
            case .invalid(let message):
                saveError = message
                return false
            case .review:
                return false
            case .create(let request):
                try await onCreate(request)
            case .update(let id, let patch):
                try await onUpdate(id, patch)
            }
            return true
        } catch {
            saveError = error.localizedDescription
            return false
        }
    }
}
