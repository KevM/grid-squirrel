import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

@Suite("Dashboard pricing")
struct DashboardPricingTests {
    @Test("Saved metadata can supply currency and time zone without inventing a price")
    func metadataOnly() {
        let metadata = SiteStoreSnapshot.Metadata(id: "a", name: "Home", timezone: "Europe/Paris", currency: "EUR")
        let pricing = DashboardPricing(today: nil, bill: nil, timeline: nil, metadata: metadata, billingDay: 1)
        #expect(pricing.knownSiteTimeZone == TimeZone(identifier: "Europe/Paris"))
        #expect(pricing.siteCurrency == "EUR")
        #expect(pricing.todayCost() == nil)
        #expect(pricing.loadTimingProjection(at: .now).activeTariff == nil)
    }

    @Test("The summary sets the time zone and the rate plan supersedes saved currency")
    func precedence() throws {
        let timeline = try MobileContractDecoder.make().decode(
            SiteTariffsTimelineResponse.self, from: Data(TariffTimelineFixture.json.utf8)
        )
        let metadata = SiteStoreSnapshot.Metadata(id: "a", name: "Home", timezone: "Europe/Paris", currency: "EUR")
        let today = SiteTodayState(timeZone: .gmt, localDate: "2026-01-01", status: .current,
                                   day: nil, etag: nil, checkedAt: .now)
        let pricing = DashboardPricing(today: today, bill: nil, timeline: timeline, metadata: metadata, billingDay: 1)
        #expect(pricing.knownSiteTimeZone == .gmt)
        #expect(pricing.siteCurrency == "USD")
    }

    @Test("Fallback timing uses an active pricing period without showing an unobserved balance")
    func fallback() {
        let period = LoadTimingPeriod(
            name: "Peak", marginalCost: nil, basis: "unobserved", cycleNetExportKwh: 9, isActive: true,
            nextStartPhrase: nil, buyRate: 0.3, sellRate: 0.1
        )
        let timing = LoadTiming(
            hasTariff: true, hasCycleData: false, activeIsCheapest: false, periods: [], pricingPeriods: [period],
            nextCheaper: nil, nextCheaperPhrase: nil, nextStartPhraseByKey: [:]
        )
        let through = Date.now
        let result = DashboardPricing.fallback(from: timing, tariffName: "Plan", through: through)
        #expect(result.activeTariff == "Plan")
        #expect(result.activeLoadTiming?.periodName == "Peak")
        #expect(result.activeLoadTiming?.balanceKwh == nil)
        #expect(result.activeLoadTiming?.energyDataThrough == through)
    }
}
