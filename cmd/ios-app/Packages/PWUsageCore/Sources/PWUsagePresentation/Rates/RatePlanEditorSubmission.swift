import PWUsageCore

/// Resolve the toolbar and its action from the same validated draft. Servers that support
/// selection reviews never take the direct write path.
enum RatePlanEditorSubmission {
    case invalid(String)
    case create(TariffPlanWriteRequest)
    case update(Int, TariffPlanPatchRequest)
    case review(TariffSelectionRequest)

    var problem: String? {
        if case .invalid(let message) = self { return message }
        return nil
    }

    init(mode: RatePlanEditorMode, draft: RatePlanDraft, reviewScope: TariffSelectionScope?) {
        if let problem = draft.validationMessage {
            self = .invalid(problem)
            return
        }
        guard let write = draft.toWriteRequest() else {
            self = .invalid("Please check all rate plan fields before saving.")
            return
        }
        if let reviewScope {
            if case .edit(let period) = mode, !Self.covers(period, with: write) {
                self = .invalid(RatePlanEditorState.shortenedEditMessage)
                return
            }
            self = .review(write.selectionRequest(scope: reviewScope))
        } else if case .edit(let period) = mode {
            self = .update(period.periodId, TariffPlanPatchRequest(
                name: write.name,
                effectiveFrom: write.effectiveFrom,
                effectiveTo: .set(write.effectiveTo),
                seasons: write.seasons
            ))
        } else {
            self = .create(write)
        }
    }

    /// A reviewed replacement preserves everything outside its range, so shortening a plan
    /// requires Edit Dates. Extending either end is safe.
    private static func covers(_ period: TariffPeriodDTO, with write: TariffPlanWriteRequest) -> Bool {
        guard write.effectiveFrom <= period.effectiveFrom else { return false }
        switch (write.effectiveTo, period.effectiveTo) {
        case (nil, _): return true
        case (.some, nil): return false
        case (.some(let until), .some(let originalEnd)): return until >= originalEnd
        }
    }
}
