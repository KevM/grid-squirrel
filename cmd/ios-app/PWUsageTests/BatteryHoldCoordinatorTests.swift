import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
@Suite("Battery hold coordinator", .serialized, .timeLimit(.minutes(1)))
struct BatteryHoldCoordinatorTests {
    @Test("Site changes discard pending state and duplicate commands are blocked")
    func siteChangeDuringCommand() async throws {
        let api = BatteryHoldAPISpy()
        api.response = .init(hold: try Self.hold(), notice: nil)
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil)
        await coordinator.batteryHoldModel.refresh()
        api.pauseCommand = true
        let pending = Task { await coordinator.batteryHoldModel.send(.restore(expectedHoldID: 1)) }
        await api.waitForCommand()
        await coordinator.batteryHoldModel.send(.restore(expectedHoldID: 1))
        #expect(api.commands.count == 1)
        coordinator.selectSite("site-2")
        api.resume()
        await pending.value
        #expect(coordinator.batteryHold.response == nil)
        #expect(coordinator.batteryHold.isSubmitting == false)
    }

    @Test("An interrupted start reconciles once after verification without replay", arguments: [true, false])
    func interruptedStart(reconnectFirst: Bool) async throws {
        let api = BatteryHoldAPISpy()
        let observer = ConfirmationRecorder()
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil)
        coordinator.batteryHoldActivityObserver = observer
        await coordinator.batteryHoldModel.refresh()
        let hold = try Self.hold()
        api.pauseCommand = true
        api.commandResult = .init(status: .succeeded, hold: hold, current: nil)
        let pending = Task { await coordinator.batteryHoldModel.send(.park(.init(mode: .auto))) }
        await api.waitForCommand()
        coordinator.launchSiteCheckFailed()
        if reconnectFirst { coordinator.authenticationRestored() }
        api.response = .init(hold: hold, notice: nil)
        api.resume()
        await pending.value
        if !reconnectFirst {
            #expect(api.readCount == 1)
            #expect(observer.events == ["refreshed:nil"])
            coordinator.authenticationRestored()
        }
        try await eventually { coordinator.batteryHold.isCurrent }
        #expect(observer.events == ["refreshed:nil", "started:\(hold.id)", "refreshed:\(hold.id)"])
        #expect(api.commands.count == 1)
        #expect(api.readCount == 2)
    }

    @Test("An interrupted start cannot create an activity for a hold that has already ended")
    func endedBeforeReconnect() async throws {
        let api = BatteryHoldAPISpy()
        let observer = ConfirmationRecorder()
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil)
        coordinator.batteryHoldActivityObserver = observer
        await coordinator.batteryHoldModel.refresh()
        api.pauseCommand = true
        api.commandResult = .init(status: .succeeded, hold: try Self.hold(), current: nil)
        let pending = Task { await coordinator.batteryHoldModel.send(.park(.init(mode: .auto))) }
        await api.waitForCommand()
        coordinator.launchSiteCheckFailed()
        api.resume()
        await pending.value
        coordinator.authenticationRestored()
        try await eventually { coordinator.batteryHold.isCurrent }
        #expect(observer.events == ["refreshed:nil", "refreshed:nil"])
        #expect(api.commands.count == 1)
    }

    @Test("Failed revalidation releases Battery Saver work and keeps saved status", arguments: [false, true])
    func suspendedRequest(command: Bool) async throws {
        let api = BatteryHoldAPISpy()
        api.response = .init(hold: try Self.hold(), notice: nil)
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil)
        await coordinator.batteryHoldModel.refresh()
        api.response = .init(hold: nil, notice: nil)
        api.pauseCommand = command
        api.pauseRead = !command
        let pending = Task {
            if command {
                await coordinator.batteryHoldModel.send(.restore(expectedHoldID: 1))
            } else {
                await coordinator.batteryHoldModel.refresh()
            }
        }
        await api.waitForCommand()
        #expect(coordinator.batteryHold.isBusy)
        coordinator.launchSiteCheckFailed()
        #expect(!coordinator.batteryHold.isBusy)
        #expect(!coordinator.batteryHold.isCurrent)
        coordinator.authenticationRestored()
        api.resume()
        await pending.value
        if command {
            try await eventually { coordinator.batteryHold.isCurrent }
            #expect(api.commands.count == 1)
        } else {
            #expect(coordinator.batteryHold.response?.hold != nil)
            #expect(!coordinator.batteryHold.isCurrent)
            api.pauseRead = false
            await coordinator.batteryHoldModel.refresh()
        }
        #expect(coordinator.batteryHold.isCurrent)
        #expect(coordinator.batteryHold.response?.hold == nil)
    }

    @Test("Session expiry clears hold state and disallows new requests")
    func signInRequired() async {
        let api = BatteryHoldAPISpy()
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil)
        await coordinator.batteryHoldModel.refresh()
        api.error = PWUsageAPIError.signInRequired
        await coordinator.batteryHoldModel.refresh()
        #expect(coordinator.requiresSignIn)
        #expect(coordinator.batteryHold.response == nil)
        let reads = api.readCount
        await coordinator.batteryHoldModel.refresh()
        #expect(api.readCount == reads)
    }

    @Test("A read finishing after sign-out cannot repopulate hold state")
    func signOutDuringRead() async {
        let api = BatteryHoldAPISpy()
        api.pauseRead = true
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil)
        let pending = Task { await coordinator.batteryHoldModel.refresh() }
        await api.waitForCommand()
        coordinator.authenticationInvalidated()
        api.resume()
        await pending.value
        #expect(coordinator.batteryHold.response == nil)
        #expect(coordinator.batteryHold.isRefreshing == false)
    }

    @Test("Restoration stays available without a battery charge reading or tariff")
    func restoreWithoutCharge() async throws {
        let api = BatteryHoldAPISpy()
        api.response = .init(hold: try Self.hold(), notice: nil)
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil)
        await coordinator.batteryHoldModel.refresh()
        #expect(coordinator.batteryHoldStateOfCharge(at: .now) == nil)
        #expect(BatteryHoldPresentation.canControl(state: coordinator.batteryHold, at: .now))
        api.response = .init(hold: nil, notice: nil)
        await coordinator.batteryHoldModel.send(.restore(expectedHoldID: 1))
        #expect(api.commands == [.restore(expectedHoldID: 1)])
    }

    @Test("Confirmed starts, stops and reads reach the Live Activity observer; failures don't")
    func liveActivityObserver() async throws {
        let api = BatteryHoldAPISpy()
        let observer = ConfirmationRecorder()
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil)
        coordinator.batteryHoldActivityObserver = observer
        await coordinator.batteryHoldModel.refresh()
        #expect(observer.events == ["refreshed:nil"])

        api.commandResult = .init(status: .succeeded, hold: try Self.hold(), current: nil)
        api.response = .init(hold: try Self.hold(), notice: nil)
        await coordinator.batteryHoldModel.send(.park(.init(mode: .auto)))
        let holdID = try Self.hold().id
        #expect(observer.events.suffix(2) == ["started:\(holdID)", "refreshed:\(holdID)"])

        api.commandResult = .init(status: .succeeded, hold: nil, current: nil)
        api.response = .init(hold: nil, notice: nil)
        await coordinator.batteryHoldModel.send(.restore(expectedHoldID: 1))
        #expect(observer.events.suffix(2) == ["stopped:\(holdID)", "refreshed:nil"])
        #expect(observer.siteIDs == Set(["site-1"]))

        let before = observer.events.count
        api.error = URLError(.timedOut)
        await coordinator.batteryHoldModel.refresh()
        #expect(observer.events.count == before)
    }

    static func hold(cancelled: Bool = false) throws -> BatteryHold {
        try BatteryHoldFixture.hold(cancelled: cancelled)
    }
}

@MainActor
final class ConfirmationRecorder: BatteryHoldActivityObserving {
    var events: [String] = []
    var siteIDs: Set<String> = []
    func batteryHoldConfirmed(_ confirmation: BatteryHoldConfirmation, siteID: String, timeZone: String?) {
        siteIDs.insert(siteID)
        switch confirmation {
        case .refreshed(let response): events.append("refreshed:\(response.hold.map { String($0.id) } ?? "nil")")
        case .started(let hold): events.append("started:\(hold.id)")
        case .stopped(let holdID): events.append("stopped:\(holdID)")
        }
    }
}
