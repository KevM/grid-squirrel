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

    @Test("Smart Shift checks idle status once without requesting setup or sending a command")
    func idle() async {
        let api = BatteryHoldAPISpy()
        let coordinator = DashboardCoordinator(siteID: "home", api: api, timerInterval: nil)
        await coordinator.batteryHoldModel.poll(siteID: "home", surface: .smartShift) {
            Issue.record("Only the setup sheet should request charge recovery")
        }
        #expect(api.readCount == 1)
        #expect(api.reserveReads == 0)
        #expect(api.commands.isEmpty)
    }

    @Test("An old sheet cannot start polling the newly selected home")
    func staleSheet() async {
        let api = BatteryHoldAPISpy()
        let coordinator = DashboardCoordinator(siteID: "home", api: api, timerInterval: nil)
        await coordinator.batteryHoldModel.poll(siteID: "previous", surface: .sheet)
        #expect(api.readCount == 0)
    }

    @Test("Closing the sheet during a status read skips charge recovery")
    func dismissed() async {
        let api = BatteryHoldAPISpy()
        let coordinator = DashboardCoordinator(siteID: "home", api: api, timerInterval: nil)
        await coordinator.batteryHoldModel.refresh()
        api.pauseRead = true
        let task = Task {
            await coordinator.batteryHoldModel.poll(siteID: "home", surface: .sheet) {
                Issue.record("A dismissed sheet attempted charge recovery")
            }
        }
        await api.waitForCommand()
        task.cancel()
        api.resume()
        await task.value
        #expect(api.readCount == 2)
        #expect(!coordinator.batteryHold.isRefreshing)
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
