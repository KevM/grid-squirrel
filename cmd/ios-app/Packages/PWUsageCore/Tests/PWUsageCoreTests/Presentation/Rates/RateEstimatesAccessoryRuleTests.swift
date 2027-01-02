import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

struct RateEstimatesAccessoryRuleTests {
    private static func visible(
        _ prompt: RateEstimatesPrompt? = .pickUtility,
        tab: AppTab = .home,
        isDemo: Bool = false,
        isDismissed: Bool = false,
        historyOffer: Bool = false,
        isHistoryOfferDismissed: Bool = false,
        yieldsTo higherPrecedence: Bool = false
    ) -> RateEstimatesAccessoryKind? {
        RateEstimatesAccessoryRule.prompt(
            prompt,
            historyOffer: historyOffer,
            selectedTab: tab,
            isDemo: isDemo,
            isDismissed: isDismissed,
            isHistoryOfferDismissed: isHistoryOfferDismissed,
            yieldsTo: higherPrecedence
        )
    }

    @Test func showsTheSetupStepOnHome() {
        #expect(Self.visible(.pickUtility) == .setup(.pickUtility))
        #expect(Self.visible(.pickPlan) == .setup(.pickPlan))
    }

    @Test func hiddenWithoutAPrompt() {
        #expect(Self.visible(nil) == nil)
    }

    @Test func hiddenOnOtherTabs() {
        for tab in [AppTab.bill, .smartShift, .settings] {
            #expect(Self.visible(tab: tab) == nil)
        }
    }

    @Test func hiddenInDemoMode() {
        #expect(Self.visible(isDemo: true) == nil)
    }

    @Test func hiddenOnceDismissedForTheSite() {
        #expect(Self.visible(isDismissed: true) == nil)
    }

    @Test func yieldsToAHigherPrecedenceAccessory() {
        #expect(Self.visible(yieldsTo: true) == nil)
    }

    @Test func offersTheHistoryGuideWithoutASetupStep() {
        #expect(Self.visible(nil, historyOffer: true) == .historyOffer)
    }

    @Test func setupPromptsOutrankTheHistoryOffer() {
        #expect(Self.visible(.pickPlan, historyOffer: true) == .setup(.pickPlan))
    }

    @Test func aDismissedSetupStepLetsTheHistoryOfferShow() {
        #expect(Self.visible(.pickPlan, isDismissed: true, historyOffer: true) == .historyOffer)
    }

    @Test func historyOfferYieldsToHistoryAccessories() {
        #expect(Self.visible(nil, historyOffer: true, yieldsTo: true) == nil)
    }

    @Test func historyOfferStaysOnHomeAndOutOfDemo() {
        for tab in [AppTab.bill, .smartShift, .settings] {
            #expect(Self.visible(nil, tab: tab, historyOffer: true) == nil)
        }
        #expect(Self.visible(nil, isDemo: true, historyOffer: true) == nil)
    }

    @Test func dismissedHistoryOfferStaysHidden() {
        #expect(Self.visible(nil, historyOffer: true, isHistoryOfferDismissed: true) == nil)
    }
}
