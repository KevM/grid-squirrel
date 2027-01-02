import Observation
import PWUsageCore

@MainActor
@Observable
final class SystemCostsModel {
    var draft: SystemCostsDraft {
        didSet {
            if !isSaving { failure = nil }
        }
    }

    private(set) var isSaving = false
    private var failure: String?
    var message: String? {
        switch draft.issue {
        case .excessiveIncentives: "Rebates and incentives can’t be more than the price."
        case .missingBatteryDate: "Enter when the Powerwall was installed."
        case nil: failure
        }
    }

    init(draft: SystemCostsDraft) {
        self.draft = draft
    }

    func submit(_ save: (SystemCostsWriteRequest) async -> String?) async -> Bool {
        guard !isSaving, let request = draft.request else { return false }
        isSaving = true
        defer { isSaving = false }
        failure = nil
        failure = await save(request)
        return failure == nil
    }
}
