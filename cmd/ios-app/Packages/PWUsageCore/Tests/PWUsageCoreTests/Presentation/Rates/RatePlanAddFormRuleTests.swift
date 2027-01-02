import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

struct RatePlanAddFormRuleTests {
    @Test func opensOnceTheTimelineHasLoaded() {
        #expect(RatePlanAddFormRule.shouldOpen(startsAddingPlan: true, timelineLoaded: true, alreadyOpened: false))
    }

    @Test func waitsForTheTimeline() {
        #expect(!RatePlanAddFormRule.shouldOpen(startsAddingPlan: true, timelineLoaded: false, alreadyOpened: false))
    }

    @Test func neverReopensAfterOpening() {
        #expect(!RatePlanAddFormRule.shouldOpen(startsAddingPlan: true, timelineLoaded: true, alreadyOpened: true))
    }

    @Test func staysClosedWithoutTheRequest() {
        #expect(!RatePlanAddFormRule.shouldOpen(startsAddingPlan: false, timelineLoaded: true, alreadyOpened: false))
    }

    @Test("A site outside the US opens manual entry even with a utility")
    func manualEntry() {
        let canada = SiteRateCountryDTO(countryCode: "CA", source: .owner, updatedAt: nil, eligibility: .outsideUS)
        let timeline = TariffTimelineFixture.timeline(country: canada)
        #expect(TariffSheetModal.changePlan(for: timeline) == .editor(.add))
    }
}
