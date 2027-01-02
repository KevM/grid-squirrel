import PWUsageCore

/// Presentation is scoped to one visit. Dismissing an editor can reload the timeline,
/// but that reload must never reopen the initial form.
struct TariffSheetRoute {
    var activeModal: TariffSheetModal?
    var pendingDeletion: TariffPeriodDTO?
    private var didOpenStartingAddForm = false

    mutating func openIfNeeded(startsAddingPlan: Bool, loaded: Bool) {
        guard RatePlanAddFormRule.shouldOpen(
            startsAddingPlan: startsAddingPlan, timelineLoaded: loaded, alreadyOpened: didOpenStartingAddForm
        ) else { return }
        didOpenStartingAddForm = true
        activeModal = .editor(.add)
    }
}
