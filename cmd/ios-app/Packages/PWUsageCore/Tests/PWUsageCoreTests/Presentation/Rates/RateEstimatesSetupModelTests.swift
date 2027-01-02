import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

@MainActor
@Suite("Country, utility and plan setup")
struct RateEstimatesSetupModelTests {
    private final class Requests {
        var events: [String] = []
        let plan = UtilityPlanDTO(label: "rs-1", name: "Residential", startDate: "2026-01-01")

        @MainActor var actions: RateEstimatesSetupActions {
            RateEstimatesSetupActions(
                inference: {
                    self.events.append("infer")
                    return .resolved(countryCode: "CA")
                },
                saveCountry: { code in
                    self.events.append(code)
                    return SiteCountryPickerModelTests.timeline(eligibility: .unitedStates, status: .pending)
                },
                search: { query in
                    self.events.append(query)
                    return ["Power"]
                },
                setUtility: { self.events.append($0) },
                skipUtility: { self.events.append("skip") },
                plans: {
                    self.events.append("load plans")
                    return [self.plan]
                },
                setPlan: { self.events.append($0) }
            )
        }
    }

    @Test func countryWaitsForExplicitConfirmationThenOffersUtility() async {
        let requests = Requests()
        let setup = RateEstimatesSetupModel(prompt: .confirmCountry, actions: requests.actions)
        setup.chooseUtility()
        guard case .country(let country) = setup.step else {
            Issue.record("Country confirmation was bypassed")
            return
        }
        await country.load()
        #expect(country.suggestions.map(\.code) == ["CA"])
        #expect(requests.events == ["infer"])
        await country.select(SiteCountryOption(code: "US"))
        setup.chooseUtility()
        guard case .utility(let utility) = setup.step else {
            Issue.record("Expected utility search")
            return
        }
        await utility.skip()
        #expect(requests.events == ["infer", "US", "skip"])
        #expect(utility.submission.isDone)
    }

    @Test func changingUtilityPreservesTheCurrentSearch() async {
        let requests = Requests()
        let setup = RateEstimatesSetupModel(prompt: .pickPlan, actions: requests.actions)
        setup.chooseUtility()
        guard case .utility(let utility) = setup.step else {
            Issue.record("Expected a utility picker")
            return
        }
        utility.search.query = "p"
        setup.chooseUtility()
        guard case .utility(let same) = setup.step else {
            Issue.record("Expected to remain on the utility picker")
            return
        }
        #expect(utility === same)
        #expect(same.search.query == "p")
        same.submission.sleep = { _ in }
        await same.select("Power")
        #expect(requests.events == ["Power"])
    }

    @Test func planUsesItsLabelAndCannotChangeUtilityWhileConfirming() async {
        let requests = Requests()
        let setup = RateEstimatesSetupModel(prompt: .pickPlan, actions: requests.actions)
        guard case .plan(let picker) = setup.step else {
            Issue.record("Expected plan list")
            return
        }
        await picker.load()
        picker.submission.sleep = { _ in setup.chooseUtility() }
        await picker.select(requests.plan)
        picker.submission.sleep = { _ in }
        #expect(requests.events == ["load plans", "rs-1"])
        #expect(picker.submission.isDone)
        guard case .plan = setup.step else {
            Issue.record("Changed utility while saving")
            return
        }
    }

    @Test func completedSearchKeepsSkipAvailableAfterClearing() async throws {
        let search = UtilitySearchModel(debounce: .zero, search: { _ in [] })
        #expect(!search.hasSearched)
        search.query = "  west  "
        try await eventually { search.state == .empty(query: "west") }
        search.query = ""
        #expect(search.state == .idle)
        #expect(search.hasSearched)
    }
}
