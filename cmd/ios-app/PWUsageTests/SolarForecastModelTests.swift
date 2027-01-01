import Observation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
struct SolarForecastModelTests {
    @Test("A site switch clears pending state before the previous provider returns")
    func switchDuringPublication() async throws {
        let harness = await AutomaticForecastHarness()
        let coordinator = harness.coordinator
        let solar = coordinator.solar
        await harness.automatic.setHold(true)
        let load = Task { await coordinator.refreshSolarForecast(manual: true) }
        try await eventuallyAsync { await harness.automatic.refreshes == 1 }
        #expect(solar.isPending)
        coordinator.selectSite("site-b")
        #expect(!solar.isPending)
        #expect(!solar.hasSettled)
        #expect(solar.householdPattern == nil)
        #expect(solar.consumerConnection == .checking)
        await harness.automatic.resume()
        await load.value
        #expect(solar.scope?.siteID == "site-b")
        #expect(solar.publication == nil)
        #expect(!solar.hasSettled)
    }

    @Test("History revoked during a provider request prevents late publication")
    func disabledWhilePublishing() async throws {
        let harness = await AutomaticForecastHarness()
        let solar = harness.coordinator.solar
        await harness.automatic.setHold(true)
        let load = Task { await harness.coordinator.loadTimingDetailAppeared() }
        try await eventuallyAsync { await harness.automatic.refreshes == 1 }
        #expect(solar.historyDisabled())
        await harness.automatic.resume()
        await load.value
        #expect(solar.layoutStatus == .disabled)
        #expect(solar.publication == nil)
        #expect(solar.state == .basic)
        #expect(solar.householdPattern != nil)
        #expect(!solar.isPending)
    }

    @Test("Cancelling a reload keeps the last publication without leaving the bill waiting")
    func cancelledReload() async throws {
        let harness = await AutomaticForecastHarness()
        let solar = harness.coordinator.solar
        await harness.coordinator.loadTimingDetailAppeared()
        let original = try #require(solar.publication)
        let reload = Task {
            await solar.refresh(purpose: .planning, manual: true) {
                #expect(solar.state == .loadingWithBasic)
                withUnsafeCurrentTask { $0?.cancel() }
                return .init(context: nil, unavailableReason: nil, billSucceeded: false,
                             billSiteID: nil, billTimeZone: nil)
            }
        }
        await reload.value
        #expect(solar.publication == original)
        #expect(solar.state == .enhanced)
        #expect(!solar.isPending)
        #expect(solar.hasSettled)
        let stale = original.fetchedAt.addingTimeInterval(LoadTimingForecastPresentation.maximumForecastAge + 1)
        #expect(!solar.billProjectionIsPending(at: stale))
        #expect(solar.pricingForecastIntervals(at: stale).isEmpty)
    }

    @Test("A dashboard reader observes publication without another dashboard change")
    func publicationObservation() async {
        let harness = await AutomaticForecastHarness()
        let coordinator = harness.coordinator
        await confirmation("intervals changed") { changed in
            _ = withObservationTracking {
                coordinator.solar.intervals
            } onChange: {
                changed()
            }
            await coordinator.refreshSolarForecast(manual: false)
        }
        #expect(coordinator.solar.publication != nil)
    }
}
