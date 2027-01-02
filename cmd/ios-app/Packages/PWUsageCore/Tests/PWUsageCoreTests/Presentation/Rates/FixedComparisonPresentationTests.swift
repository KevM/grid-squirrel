import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

@Suite("Fixed comparison rows and picker")
struct FixedComparisonPresentationTests {
    typealias Fixture = FixedComparisonFixture
    private let locale = Locale(identifier: "en_US")

    // MARK: Row copy

    @Test func rowShowsNameAndCurrencyFormattedRate() {
        let row = Fixture.row(Fixture.reference())
        #expect(FixedComparisonPresentation.title(row) == "Standard Residential")
        #expect(FixedComparisonPresentation.rate(row, currency: "USD", locale: locale) == "$0.16 / kWh")
        #expect(FixedComparisonPresentation.isEstimated(row))
    }

    @Test func estimatedBadgeOnlyForEstimatedStoredReferences() {
        #expect(!FixedComparisonPresentation.isEstimated(Fixture.row(Fixture.reference(source: .manual))))
        #expect(!FixedComparisonPresentation.isEstimated(Fixture.row(nil)))
        let staged = FixedComparisonChoice.publicPlan(label: "L", name: "Plan", buyRate: 0.2)
            .stagedReference(from: "2024-01-01", to: nil)
        #expect(!FixedComparisonPresentation.isEstimated(Fixture.row(staged)))
    }

    @Test func detailJoinsRateAndBadge() {
        #expect(FixedComparisonPresentation.detail(Fixture.row(Fixture.reference()), currency: "USD", locale: locale)
            == "$0.16 / kWh · Estimated")
        let manual = Fixture.row(Fixture.reference(source: .manual))
        #expect(FixedComparisonPresentation.detail(manual, currency: "USD", locale: locale)
            == "$0.16 / kWh")
    }

    @Test func gapRowReadsNoFixedComparisonYet() {
        let gap = Fixture.row(nil)
        #expect(FixedComparisonPresentation.title(gap) == "No fixed comparison yet")
        #expect(FixedComparisonPresentation.rate(gap, currency: "USD", locale: locale) == nil)
        #expect(FixedComparisonPresentation.detail(gap, currency: "USD", locale: locale) == nil)
    }

    @Test func rowRangeUsesTheClippedDates() {
        #expect(FixedComparisonPresentation.range(Fixture.row(nil, from: "2024-03-01", to: nil))
            == "Mar 1, 2024 – Present")
    }

    @Test func footerAndButtonCopy() {
        #expect(FixedComparisonPresentation.footer
            == "Savings compare each plan with this fixed plan. Changing it never changes the plan for your energy.")
        #expect(FixedComparisonPresentation.heading == "Fixed comparison plan")
        #expect(FixedComparisonPresentation.changeTitle == "Change")
        #expect(FixedComparisonPresentation.enterRatesTitle == "Enter rates myself")
    }

    // MARK: Picker

    @Test func fixedPlansKeepsFixedAndPutsTheDefaultFirst() {
        let plans = [
            Fixture.plan("TOU", kind: .timeOfUse), Fixture.plan("A"), Fixture.plan("B", isDefault: true),
            Fixture.plan("C", isDefault: false), Fixture.plan("Legacy", kind: nil)
        ]
        #expect(FixedComparisonPresentation.fixedPlans(plans).map(\.label) == ["B", "A", "C"])
    }

    @Test func optionsCarryTheFirstFlatRate() throws {
        let options = FixedComparisonPresentation.options(from: [Fixture.plan("A"), Fixture.plan("B", rate: nil)])
        #expect(options.map(\.label) == ["A", "B"])
        #expect(options.first?.buyRate == 0.16)
        #expect(options.last?.buyRate == nil)
        #expect(options.first?.rateText(currency: "USD", locale: locale) == "$0.16 / kWh")
        #expect(options.last?.rateText(currency: "USD", locale: locale) == nil)
    }

    @Test func lockedRangeRequestSendsExactlyThatRange() throws {
        let request = FixedRatePlanDraft.makeSelectionRequest(
            name: "Mine", buyRate: 0.2, sellRate: 0, range: (from: "2024-03-01", to: "2024-12-31")
        )
        #expect(request.scope == .reference)
        #expect(request.effectiveFrom == "2024-03-01")
        #expect(request.effectiveTo == "2024-12-31")
        let open = FixedRatePlanDraft.makeSelectionRequest(
            name: " ", buyRate: 0.2, sellRate: 0, range: (from: "2025-01-01", to: nil)
        )
        #expect(open.effectiveTo == nil)
        if case let .manual(name, seasons) = open.candidate {
            #expect(name == "Fixed comparison plan")
            #expect(seasons.first?.weekdayPeriods.first?.buyRate == 0.2)
        } else {
            Issue.record("expected a manual candidate")
        }
    }
}
