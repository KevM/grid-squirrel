import Observation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
@Suite("Battery hold model", .timeLimit(.minutes(1)))
struct BatteryHoldModelTests {
    @Test("Dashboard reads track status changes in the nested model")
    func observation() async {
        let coordinator = DashboardCoordinator(siteID: "home", api: BatteryHoldAPISpy(), timerInterval: nil)
        await confirmation("Status changed") { changed in
            _ = withObservationTracking {
                coordinator.batteryHold.isRefreshing
            } onChange: {
                changed()
            }
            await coordinator.batteryHoldModel.refresh()
        }
    }

    @Test("A retained model cannot use a fresh snapshot after losing its session")
    func detached() async throws {
        let api = BatteryHoldAPISpy()
        weak var session: DashboardCoordinator?
        let model: BatteryHoldModel
        do {
            let coordinator = DashboardCoordinator(siteID: "home", api: api, timerInterval: nil)
            session = coordinator
            model = coordinator.batteryHoldModel
            await model.refresh()
            #expect(model.state.isCurrent)
        }
        try await eventually { session == nil }
        await model.send(.park(.init(mode: .auto)))
        await model.refresh()
        #expect(api.commands.isEmpty)
        #expect(api.readCount == 1)
    }
}
