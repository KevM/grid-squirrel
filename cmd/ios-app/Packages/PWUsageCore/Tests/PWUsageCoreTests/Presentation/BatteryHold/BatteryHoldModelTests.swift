import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

@MainActor
@Suite("Battery Saver commands", .timeLimit(.minutes(1)))
struct BatteryHoldModelTests {
    @MainActor
    final class Session: BatteryHoldSession {
        var selectedSiteID = "site-1"
        var siteGeneration = 0
        var canRequestAccountData = true
        var requiresTeslaReconnect = false
        var sceneIsActive = true
        let now: () -> Date
        var verifyCommandAccess: (@MainActor (String) async throws -> Void)?
        private let api: BatteryHoldAPISpy
        lazy var model = BatteryHoldModel(holdAPI: api, reader: api, session: self)

        init(api: BatteryHoldAPISpy, now: @escaping () -> Date = Date.init) {
            self.api = api
            self.now = now
        }

        func leave() {
            sceneIsActive = false
            model.state.leave()
        }

        func reportBatteryHold(_ confirmation: BatteryHoldConfirmation, siteID: String) {}
        func batteryHoldSignInRequired() { canRequestAccountData = false }
        func batteryHoldRequiresReconnect(commandPermission: Bool) { requiresTeslaReconnect = true }
    }

    @Test("Start, restore and dismiss reconcile server state")
    func commands() async throws {
        let api = BatteryHoldAPISpy()
        let session = Session(api: api)
        await session.model.refresh()
        #expect(session.model.state.isCurrent)
        api.commandResult = .init(status: .succeeded, hold: try BatteryHoldFixture.hold(), current: nil)
        api.response = .init(hold: try BatteryHoldFixture.hold(), notice: nil)
        await session.model.send(.park(.init(mode: .auto)))
        #expect(session.model.state.response?.hold?.targetReserve == 80)
        api.commandResult = .init(status: .reserveChanged, hold: nil, current: 45)
        api.response = .init(hold: nil, notice: try BatteryHoldFixture.hold(cancelled: true))
        await session.model.send(.restore(expectedHoldID: 1))
        #expect(session.model.state.response?.hold == nil)
        #expect(session.model.state.response?.notice?.cancelledObservedReserve == 45)
        api.commandResult = .init(status: .succeeded, hold: nil, current: nil)
        api.response = .init(hold: nil, notice: nil)
        await session.model.send(.dismiss)
        #expect(session.model.state.response?.notice == nil)
        #expect(api.commands.count == 3)
    }

    @Test("A fresh cached hold cannot authorize a command without connectivity")
    func offlineCommand() async throws {
        let api = BatteryHoldAPISpy()
        api.response = .init(hold: try BatteryHoldFixture.hold(), notice: nil)
        let session = Session(api: api)
        await session.model.refresh()
        session.verifyCommandAccess = { _ in throw URLError(.notConnectedToInternet) }
        await session.model.send(.restore(expectedHoldID: 1))
        #expect(api.commands.isEmpty)
    }

    @Test("Failed refresh preserves saved state but prevents commands")
    func failedRefresh() async throws {
        let api = BatteryHoldAPISpy()
        api.response = .init(hold: try BatteryHoldFixture.hold(), notice: nil)
        let session = Session(api: api)
        await session.model.refresh()
        api.error = URLError(.notConnectedToInternet)
        await session.model.refresh()
        #expect(session.model.state.response?.hold != nil)
        #expect(session.model.state.isCurrent == false)
        await session.model.send(.restore(expectedHoldID: 1))
        #expect(api.commands.isEmpty)
        api.error = nil
        await session.model.refresh()
        #expect(session.model.state.isCurrent)
    }

    @Test("Permission and charge-change errors are actionable")
    func commandErrors() async {
        let api = BatteryHoldAPISpy()
        let session = Session(api: api)
        await session.model.refresh()
        api.error = PWUsageAPIError.requestRejected(statusCode: 409, message: "needs_reauth")
        await session.model.send(.park(.init(mode: .auto)))
        #expect(session.model.state.failure == .needsReauthentication)
        #expect(session.requiresTeslaReconnect)
        let choiceSession = Session(api: api)
        api.error = nil
        await choiceSession.model.refresh()
        api.error = PWUsageAPIError.requestRejected(statusCode: 422, message: "needs_choice")
        await choiceSession.model.send(.park(.init(mode: .auto)))
        #expect(choiceSession.model.state.requiresReserveChoice)
        #expect(choiceSession.model.state.failure == .needsChoice)
    }

    @Test("A pending Tesla reserve sync reports a safe retry without losing confirmed state")
    func reserveSyncPending() async throws {
        let api = BatteryHoldAPISpy()
        let session = Session(api: api)
        await session.model.refresh()
        api.error = PWUsageAPIError.requestRejected(statusCode: 409, message: "reserve_sync_pending")
        await session.model.send(.park(.init(mode: .auto)))
        #expect(session.model.state.failure == .reserveSyncPending)
        #expect(session.model.state.isCurrent)
        #expect(session.model.state.failure?.message.contains("last Battery Saver") == true)
        api.error = nil
        api.commandResult = .init(status: .succeeded, hold: try BatteryHoldFixture.hold(), current: nil)
        api.response = .init(hold: try BatteryHoldFixture.hold(), notice: nil)
        await session.model.send(.park(.init(mode: .auto)))
        #expect(session.model.state.failure == nil)
        #expect(session.model.state.response?.hold != nil)
    }

    @Test("A temporary start pause keeps confirmed status and allows a later restore")
    func pausedStart() async throws {
        let api = BatteryHoldAPISpy()
        let session = Session(api: api)
        await session.model.refresh()
        api.error = PWUsageAPIError.requestRejected(statusCode: 503, message: "battery_saver_starts_paused")
        await session.model.send(.park(.init(mode: .auto)))
        #expect(session.model.state.failure == .startsPaused)
        #expect(session.model.state.failure?.message ==
            String(localized: "Battery Saver starts are temporarily paused. Try again later."))
        #expect(session.model.state.isCurrent)
        #expect(!session.requiresTeslaReconnect)
        #expect(api.commands.count == 1)

        api.error = nil
        api.response = .init(hold: try BatteryHoldFixture.hold(), notice: nil)
        await session.model.refresh()
        #expect(session.model.state.failure == nil)
        api.response = .init(hold: nil, notice: nil)
        await session.model.send(.restore(expectedHoldID: 1))
        #expect(api.commands.last == .restore(expectedHoldID: 1))
        #expect(session.model.state.response?.hold == nil)
    }

    @Test("An unrelated service outage still requires fresh Battery Saver status")
    func genericStartFailure() async {
        let api = BatteryHoldAPISpy()
        let session = Session(api: api)
        await session.model.refresh()
        api.error = PWUsageAPIError.recoverableServerError(statusCode: 503)
        await session.model.send(.park(.init(mode: .auto)))
        #expect(session.model.state.failure == .unavailable)
        #expect(!session.model.state.isCurrent)
    }

    @Test("Expired hold status cannot authorize a new command")
    func expiredStatus() async {
        let api = BatteryHoldAPISpy()
        var now = Date.now
        let session = Session(api: api, now: { now })
        await session.model.refresh()
        now = now.addingTimeInterval(121)
        await session.model.send(.park(.init(mode: .auto)))
        #expect(api.commands.isEmpty)
        #expect(BatteryHoldPresentation.toolbarAccessibilityLabel(state: session.model.state, at: now)
            .contains("unknown"))
    }

    @Test("Battery Saver toolbar accessibility labels describe unknown, idle and active status")
    func batterySaverNavigationLabels() async throws {
        let now = Date.now
        let unknown = BatteryHoldState()
        #expect(BatteryHoldPresentation.toolbarAccessibilityLabel(state: unknown, at: now)
            == "Battery Saver, status unknown")

        let api = BatteryHoldAPISpy()
        let session = Session(api: api, now: { now })
        await session.model.refresh()
        #expect(BatteryHoldPresentation.toolbarAccessibilityLabel(state: session.model.state, at: now)
            == "Battery Saver. Open Battery Saver.")

        api.response = .init(hold: try BatteryHoldFixture.hold(), notice: nil)
        await session.model.refresh()
        #expect(BatteryHoldPresentation.toolbarAccessibilityLabel(state: session.model.state, at: now)
            == "Battery Saver on, saving your Powerwall at 80%. Open Battery Saver.")
    }

    @Test("Cancelling a pending refresh does not publish its response")
    func cancelledRead() async {
        let api = BatteryHoldAPISpy()
        api.pauseRead = true
        let session = Session(api: api)
        let pending = Task { await session.model.refresh() }
        await api.waitForCommand()
        pending.cancel()
        api.resume()
        await pending.value
        #expect(session.model.state.response == nil)
        #expect(session.model.state.isRefreshing == false)
        #expect(session.model.state.failure == nil)
    }

    @Test("Periodic refreshes coalesce across the screen and sheet")
    func refreshCadence() async {
        let api = BatteryHoldAPISpy()
        var now = Date.now
        let session = Session(api: api, now: { now })
        await session.model.refresh()
        now = now.addingTimeInterval(30)
        await session.model.refresh(force: false)
        #expect(api.readCount == 1)
        now = now.addingTimeInterval(30)
        await session.model.refresh(force: false)
        #expect(api.readCount == 2)
    }

    @Test("Reserve previews cannot cross a new session at the same home")
    func reserveSession() async {
        let api = BatteryHoldAPISpy()
        let session = Session(api: api)
        await session.model.refresh()
        #expect(api.reserveReads == 0)
        api.pauseRead = true
        let read = Task { await session.model.readSetupReserve(siteID: session.selectedSiteID) }
        await api.waitForCommand()
        session.siteGeneration += 1
        api.resume()
        #expect(await read.value == nil)
        #expect(api.reserveReads == 1)
    }

    @Test("An unavailable optional reserve preview leaves confirmed status alone")
    func missingReserve() async {
        let api = BatteryHoldAPISpy()
        let session = Session(api: api)
        await session.model.refresh()
        let confirmed = session.model.state
        api.error = URLError(.timedOut)
        #expect(await session.model.readSetupReserve(siteID: session.selectedSiteID) == nil)
        #expect(session.model.state == confirmed)
        api.error = nil
        #expect(await session.model.readSetupReserve(siteID: session.selectedSiteID)?.reserve == 20)
    }
}
