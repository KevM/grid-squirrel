import PWUsageCore
import Testing

struct RateEstimatesPromptTests {
    private func estimates(_ status: SiteRateEstimatesDTO.Status) -> SiteRateEstimatesDTO {
        SiteRateEstimatesDTO(
            status: status, utilityName: nil, teslaPlanOutOfDate: false, newerPlanName: nil,
            newerPlanStart: nil, newestRevisionStart: nil, mayBeOutdated: false
        )
    }

    @Test func automaticPromptsFollowDiscovery() {
        #expect(RateEstimatesPrompt.suggested(for: nil) == nil)
        #expect(RateEstimatesPrompt.suggested(for: estimates(.needsPlan)) == .pickPlan)
        #expect(RateEstimatesPrompt.suggested(for: estimates(.needsUtility)) == .pickUtility)
        for status in [SiteRateEstimatesDTO.Status.ready, .pending, .skipped, .failed] {
            #expect(RateEstimatesPrompt.suggested(for: estimates(status)) == nil)
        }
    }

    @Test func countryTakesPrecedenceOverPlan() {
        var data = estimates(.needsPlan)
        data.needsCountryConfirmation = true
        #expect(RateEstimatesPrompt.suggested(for: data) == .confirmCountry)
        #expect(RateEstimatesPrompt.utilityRow(for: data) == .confirmCountry)
    }

    @Test func manualCorrectionIsAvailableWithoutAnAutomaticPrompt() {
        var data = estimates(.skipped)
        data.eligibility = .outsideUS
        #expect(RateEstimatesPrompt.suggested(for: data) == nil)
        #expect(RateEstimatesPrompt.utilityRow(for: data) == .confirmCountry)
        #expect(RateEstimatesPrompt.utilityRow(for: nil) == .pickUtility)
    }

    @Test func searchTermsAndIdentities() {
        #expect(UtilitySearchQuery("  x ") == nil)
        #expect(UtilitySearchQuery("  AB\n")?.term == "AB")
        #expect(UtilitySearchQuery.uniqueNames(["Z", "A", "Z", "a"]) == ["Z", "A", "a"])
    }
}
