import Foundation
@testable import PWUsage
import Testing

extension PWUsageAppModelTests {
    @Test("Bill offers only cars with planned charges and opens the selected car in Smart Shift")
    func billOpensPlannedCar() async throws {
        let site = Self.site("site-1")
        let model = try makeModel(api: ApplicationAPISpy(sites: [site]))
        await model.bootstrap()
        model.selectTab(.bill)
        let coordinator = try #require(model.coordinator)
        let bill = BillView(coordinator: coordinator, site: site, onOpenSmartShift: { model.selectTab(.smartShift) })
        let end = "2026-12-10T10:00:00Z"
        let card = bill.plannedEvCard(EvPlanFixtures.forecast(vehicles: [
            EvPlanFixtures.plan(jobID: "covered"),
            EvPlanFixtures.plan(jobID: "car-1", chargeEndAt: end),
            EvPlanFixtures.plan(jobID: "car-2", chargeEndAt: end)
        ]))
        #expect(card.plannedVehicles.map(\.vehicleJobId) == ["car-1", "car-2"])
        let open = try #require(card.onOpenSmartShift)
        open("car-2")
        #expect(model.selectedTab == .smartShift)
        #expect(coordinator.focusedEvVehicleJobID == "car-2")
    }

    @Test("Smart Shift deep link switches to target site, tab, and focused EV job")
    func smartShiftDeepLinkOpensTargetSiteAndJob() async throws {
        let api = ApplicationAPISpy(sites: [Self.site("site-1"), Self.site("site-2")])
        let model = try makeModel(api: api)
        await model.bootstrap()
        #expect(model.selectedSiteID == "site-1")

        let url = try #require(URL(string: "pwusage://smart-shift?siteId=site-2&jobId=car-2"))
        await model.openNavigationURL(url)

        #expect(model.selectedSiteID == "site-2")
        #expect(model.selectedTab == .smartShift)
        #expect(model.coordinator?.focusedEvVehicleJobID == "car-2")
    }
}
