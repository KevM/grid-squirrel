import PWUsageCore
import SwiftUI

extension DashboardSheet {
    /// The root sheet that opens the picker for an estimate setup step.
    static func rateEstimates(_ prompt: RateEstimatesPrompt) -> DashboardSheet {
        switch prompt {
        case .confirmCountry: .confirmCountry
        case .pickUtility: .chooseUtility
        case .pickPlan: .choosePlan
        }
    }
}

/// Presents the country, utility or rate plan picker. A confirmed US country continues to the
/// utility, and the plan step can go back to the utility, so the owner makes one choice at a time.
struct RateEstimatesSetupSheet: View {
    let utilityName: String?
    @State private var setup: RateEstimatesSetupModel

    init(prompt: RateEstimatesPrompt, utilityName: String?, actions: TariffTimelineActions) {
        self.utilityName = utilityName
        _setup = State(initialValue: RateEstimatesSetupModel(prompt: prompt, actions: actions.estimateSetup))
    }

    var body: some View {
        switch setup.step {
        case .country(let model):
            SiteCountryPickerView(model: model, onPublicPlansAvailable: setup.chooseUtility)
        case .utility(let model):
            UtilityPickerView(model: model)
        case .plan(let model):
            UtilityPlanPickerView(
                utilityName: RateEstimatesPresentation.planPickerUtilityName(utilityName),
                model: model,
                onChangeUtility: setup.chooseUtility
            )
        }
    }
}
