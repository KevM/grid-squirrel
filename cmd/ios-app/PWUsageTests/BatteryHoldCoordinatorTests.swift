import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
@Suite("Battery hold coordinator", .serialized, .timeLimit(.minutes(1)))
struct BatteryHoldCoordinatorTests {
    @Test("Start, restore and dismiss reconcile server state")
    func commands() async throws {
        let api = BatteryHoldAPISpy()
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil)
        await coordinator.batteryHoldModel.refresh()
        #expect(coordinator.batteryHold.isCurrent)
        api.commandResult = .init(status: .succeeded, hold: try Self.hold(), current: nil)
        api.response = .init(hold: try Self.hold(), notice: nil)
        await coordinator.batteryHoldModel.send(.park(.init(mode: .auto)))
        #expect(coordinator.batteryHold.response?.hold?.targetReserve == 80)
        api.commandResult = .init(status: .reserveChanged, hold: nil, current: 45)
        api.response = .init(hold: nil, notice: try Self.hold(cancelled: true))
        await coordinator.batteryHoldModel.send(.restore(expectedHoldID: 1))
        #expect(coordinator.batteryHold.response?.hold == nil)
        #expect(coordinator.batteryHold.response?.notice?.cancelledObservedReserve == 45)
        api.commandResult = .init(status: .succeeded, hold: nil, current: nil)
        api.response = .init(hold: nil, notice: nil)
        await coordinator.batteryHoldModel.send(.dismiss)
        #expect(coordinator.batteryHold.response?.notice == nil)
        #expect(api.commands.count == 3)
    }

    @Test("A fresh cached hold cannot authorize a command without connectivity")
    func offlineCommand() async throws {
        let api = BatteryHoldAPISpy()
        api.response = .init(hold: try Self.hold(), notice: nil)
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil)
        await coordinator.batteryHoldModel.refresh()
        coordinator.verifyCommandAccess = { _ in throw URLError(.notConnectedToInternet) }
        await coordinator.batteryHoldModel.send(.restore(expectedHoldID: 1))
        #expect(api.commands.isEmpty)
    }

    @Test("Failed refresh preserves saved state but prevents commands")
    func failedRefresh() async throws {
        let api = BatteryHoldAPISpy()
        api.response = .init(hold: try Self.hold(), notice: nil)
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil)
        await coordinator.batteryHoldModel.refresh()
        api.error = URLError(.notConnectedToInternet)
        await coordinator.batteryHoldModel.refresh()
        #expect(coordinator.batteryHold.response?.hold != nil)
        #expect(coordinator.batteryHold.isCurrent == false)
        await coordinator.batteryHoldModel.send(.restore(expectedHoldID: 1))
        #expect(api.commands.isEmpty)
        api.error = nil
        await coordinator.batteryHoldModel.refresh()
        #expect(coordinator.batteryHold.isCurrent)
    }

    @Test("Permission and charge-change errors are actionable")
    func commandErrors() async {
        let api = BatteryHoldAPISpy()
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil)
        await coordinator.batteryHoldModel.refresh()
        api.error = PWUsageAPIError.requestRejected(statusCode: 409, message: "needs_reauth")
        await coordinator.batteryHoldModel.send(.park(.init(mode: .auto)))
        #expect(coordinator.batteryHold.failure == .needsReauthentication)
        #expect(coordinator.requiresTeslaReconnect)
        let choiceCoordinator = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil)
        api.error = nil
        await choiceCoordinator.batteryHoldModel.refresh()
        api.error = PWUsageAPIError.requestRejected(statusCode: 422, message: "needs_choice")
        await choiceCoordinator.batteryHoldModel.send(.park(.init(mode: .auto)))
        #expect(choiceCoordinator.batteryHold.requiresReserveChoice)
        #expect(choiceCoordinator.batteryHold.failure == .needsChoice)
    }

    @Test("A pending Tesla reserve sync reports a safe retry without losing confirmed state")
    func reserveSyncPending() async throws {
        let api = BatteryHoldAPISpy()
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil)
        await coordinator.batteryHoldModel.refresh()
        api.error = PWUsageAPIError.requestRejected(statusCode: 409, message: "reserve_sync_pending")
        await coordinator.batteryHoldModel.send(.park(.init(mode: .auto)))
        #expect(coordinator.batteryHold.failure == .reserveSyncPending)
        #expect(coordinator.batteryHold.isCurrent)
        #expect(coordinator.batteryHold.failure?.message.contains("last Battery Saver") == true)
        api.error = nil
        api.commandResult = .init(status: .succeeded, hold: try Self.hold(), current: nil)
        api.response = .init(hold: try Self.hold(), notice: nil)
        await coordinator.batteryHoldModel.send(.park(.init(mode: .auto)))
        #expect(coordinator.batteryHold.failure == nil)
        #expect(coordinator.batteryHold.response?.hold != nil)
    }

    @Test("A temporary start pause keeps confirmed status and allows a later restore")
    func pausedStart() async throws {
        let api = BatteryHoldAPISpy()
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil)
        await coordinator.batteryHoldModel.refresh()
        api.error = PWUsageAPIError.requestRejected(statusCode: 503, message: "battery_saver_starts_paused")
        await coordinator.batteryHoldModel.send(.park(.init(mode: .auto)))
        #expect(coordinator.batteryHold.failure == .startsPaused)
        #expect(coordinator.batteryHold.failure?.message ==
            String(localized: "Battery Saver starts are temporarily paused. Try again later."))
        #expect(coordinator.batteryHold.isCurrent)
        #expect(!coordinator.requiresTeslaReconnect)
        #expect(api.commands.count == 1)

        api.error = nil
        api.response = .init(hold: try Self.hold(), notice: nil)
        await coordinator.batteryHoldModel.refresh()
        #expect(coordinator.batteryHold.failure == nil)
        api.response = .init(hold: nil, notice: nil)
        await coordinator.batteryHoldModel.send(.restore(expectedHoldID: 1))
        #expect(api.commands.last == .restore(expectedHoldID: 1))
        #expect(coordinator.batteryHold.response?.hold == nil)
    }

    @Test("An unrelated service outage still requires fresh Battery Saver status")
    func genericStartFailure() async {
        let api = BatteryHoldAPISpy()
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil)
        await coordinator.batteryHoldModel.refresh()
        api.error = PWUsageAPIError.recoverableServerError(statusCode: 503)
        await coordinator.batteryHoldModel.send(.park(.init(mode: .auto)))
        #expect(coordinator.batteryHold.failure == .unavailable)
        #expect(!coordinator.batteryHold.isCurrent)
    }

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

    @Test("Expired hold status cannot authorize a new command")
    func expiredStatus() async {
        let api = BatteryHoldAPISpy()
        var now = Date.now
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, now: { now }, timerInterval: nil)
        await coordinator.batteryHoldModel.refresh()
        now = now.addingTimeInterval(121)
        await coordinator.batteryHoldModel.send(.park(.init(mode: .auto)))
        #expect(api.commands.isEmpty)
        #expect(BatteryHoldPresentation.toolbarAccessibilityLabel(state: coordinator.batteryHold, at: now)
            .contains("unknown"))
    }

    @Test("Battery Saver toolbar accessibility labels describe unknown, idle and active status")
    func batterySaverNavigationLabels() async throws {
        let now = Date.now
        let unknown = BatteryHoldState()
        #expect(BatteryHoldPresentation.toolbarAccessibilityLabel(state: unknown, at: now)
            == "Battery Saver, status unknown")

        let api = BatteryHoldAPISpy()
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, now: { now }, timerInterval: nil)
        await coordinator.batteryHoldModel.refresh()
        #expect(BatteryHoldPresentation.toolbarAccessibilityLabel(state: coordinator.batteryHold, at: now)
            == "Battery Saver. Open Battery Saver.")

        api.response = .init(hold: try Self.hold(), notice: nil)
        await coordinator.batteryHoldModel.refresh()
        #expect(BatteryHoldPresentation.toolbarAccessibilityLabel(state: coordinator.batteryHold, at: now)
            == "Battery Saver on, saving your Powerwall at 80%. Open Battery Saver.")
    }

    @Test("Cancelling a pending refresh does not publish its response")
    func cancelledRead() async {
        let api = BatteryHoldAPISpy()
        api.pauseRead = true
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil)
        let pending = Task { await coordinator.batteryHoldModel.refresh() }
        await api.waitForCommand()
        pending.cancel()
        api.resume()
        await pending.value
        #expect(coordinator.batteryHold.response == nil)
        #expect(coordinator.batteryHold.isRefreshing == false)
        #expect(coordinator.batteryHold.failure == nil)
    }

    @Test("Periodic refreshes coalesce across the screen and sheet")
    func refreshCadence() async {
        let api = BatteryHoldAPISpy()
        var now = Date.now
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, now: { now }, timerInterval: nil)
        await coordinator.batteryHoldModel.refresh()
        now = now.addingTimeInterval(30)
        await coordinator.batteryHoldModel.refresh(force: false)
        #expect(api.readCount == 1)
        now = now.addingTimeInterval(30)
        await coordinator.batteryHoldModel.refresh(force: false)
        #expect(api.readCount == 2)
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
        let json = cancelled ? BatteryHoldTests.holdJSON
            .replacingOccurrences(of: "\"active\"", with: "\"cancelled\"")
            .replacingOccurrences(of: "\"cancelled_observed_reserve\":null",
                                  with: "\"cancelled_observed_reserve\":45") : BatteryHoldTests.holdJSON
        return try MobileContractDecoder.make().decode(BatteryHold.self, from: Data(json.utf8))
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
