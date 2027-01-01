import Foundation
import Observation
import PWUsageCore

/// The plans on the chosen utility's residential schedule, and the owner's pick among them.
@MainActor
@Observable
final class UtilityPlanPickerModel {
    enum State: Equatable {
        case loading
        case loaded([UtilityPlanDTO])
        case failed
    }

    static let saveFailureMessage = "Couldn’t save your rate plan. Check your connection and try again."

    private(set) var state: State = .loading
    let submission: PickerSubmission<Void>
    @ObservationIgnored private var loadGeneration = 0
    @ObservationIgnored private let loadPlans: () async throws -> [UtilityPlanDTO]
    @ObservationIgnored private let selectPlan: (String) async throws -> Void

    init(
        confirmationHold: Duration = PickerChoice.defaultConfirmationHold,
        loadPlans: @escaping () async throws -> [UtilityPlanDTO],
        selectPlan: @escaping (String) async throws -> Void
    ) {
        submission = PickerSubmission(confirmationHold: confirmationHold)
        self.loadPlans = loadPlans
        self.selectPlan = selectPlan
    }

    static func sinceLabel(for plan: UtilityPlanDTO) -> String {
        "Since \(RatePlanTimelineFormatting.displayDate(plan.startDate))"
    }

    func load() async {
        guard !submission.isSaving, !submission.isDone else { return }
        loadGeneration += 1
        let generation = loadGeneration
        state = .loading
        do {
            let plans = try await loadPlans()
            guard !Task.isCancelled, generation == loadGeneration else { return }
            state = .loaded(plans)
        } catch {
            guard !Task.isCancelled, generation == loadGeneration else { return }
            state = .failed
        }
    }

    func select(_ plan: UtilityPlanDTO) async {
        await submission.submit(id: plan.label, failureMessage: Self.saveFailureMessage) {
            try await selectPlan(plan.label)
        }
    }
}
