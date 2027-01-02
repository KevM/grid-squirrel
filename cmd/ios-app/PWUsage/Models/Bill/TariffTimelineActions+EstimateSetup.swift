extension TariffTimelineActions {
    var estimateSetup: RateEstimatesSetupActions {
        RateEstimatesSetupActions(
            inference: siteCountryInference, saveCountry: setSiteCountry,
            search: searchUtilities, setUtility: setUtility, skipUtility: skipUtility,
            plans: utilityPlans, setPlan: setUtilityPlan
        )
    }
}
