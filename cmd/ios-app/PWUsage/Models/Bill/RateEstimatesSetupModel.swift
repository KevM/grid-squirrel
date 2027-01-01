import Observation
import PWUsageCore

/// Only the requests used by public-rate setup. A picker has no access to tariff
/// deletion, Tesla sync, or the selection and handoff commit paths.
struct RateEstimatesSetupActions {
    let inference: @MainActor () async -> SiteCountryInference
    let saveCountry: @MainActor (String) async throws -> SiteTariffsTimelineResponse
    let search: @MainActor (String) async throws -> [String]
    let setUtility: @MainActor (String) async throws -> Void
    let skipUtility: @MainActor () async throws -> Void
    let plans: @MainActor () async throws -> [UtilityPlanDTO]
    let setPlan: @MainActor (String) async throws -> Void
}

extension TariffTimelineActions {
    var estimateSetup: RateEstimatesSetupActions {
        RateEstimatesSetupActions(
            inference: siteCountryInference, saveCountry: setSiteCountry,
            search: searchUtilities, setUtility: setUtility, skipUtility: skipUtility,
            plans: utilityPlans, setPlan: setUtilityPlan
        )
    }
}

/// One sheet owns one active picker. A country confirmation or Change Utility can
/// continue in place. A successful utility or plan choice closes the entire sheet.
@MainActor
@Observable
final class RateEstimatesSetupModel {
    enum Step {
        case country(SiteCountryPickerModel)
        case utility(UtilityPickerModel)
        case plan(UtilityPlanPickerModel)
    }

    private let actions: RateEstimatesSetupActions
    private(set) var step: Step

    init(prompt: RateEstimatesPrompt, actions: RateEstimatesSetupActions) {
        self.actions = actions
        step = switch prompt {
        case .confirmCountry:
            .country(SiteCountryPickerModel(inference: actions.inference, save: actions.saveCountry))
        case .pickUtility:
            Self.utilityStep(actions)
        case .pickPlan:
            .plan(UtilityPlanPickerModel(loadPlans: actions.plans, selectPlan: actions.setPlan))
        }
    }

    func chooseUtility() {
        switch step {
        case .country(let country):
            guard country.outcome == .publicPlansAvailable else { return }
        case .plan(let plan):
            guard !plan.submission.isSaving, !plan.submission.isDone else { return }
        case .utility:
            return
        }
        step = Self.utilityStep(actions)
    }

    private static func utilityStep(_ actions: RateEstimatesSetupActions) -> Step {
        .utility(UtilityPickerModel(
            search: actions.search, setUtility: actions.setUtility, skipUtility: actions.skipUtility
        ))
    }
}
