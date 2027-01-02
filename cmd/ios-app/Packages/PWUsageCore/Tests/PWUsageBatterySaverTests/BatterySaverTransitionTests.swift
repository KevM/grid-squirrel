import Foundation
import PWUsageBatterySaver
import Testing

struct BatterySaverTransitionTests {
    private let hold = BatteryHold(
        id: 1, siteID: "home", status: .active, mode: .auto, originalReserve: 20, targetReserve: 80,
        createdAt: Date(timeIntervalSince1970: 0), safetyExpiresAt: Date(timeIntervalSince1970: 3600),
        cancelledObservedReserve: nil
    )

    @Test("Restore requires the original hold and a current snapshot")
    func restore() {
        var state = BatteryHoldState()
        let now = Date()
        state.confirm(.init(hold: hold, notice: nil), asOf: 0, at: now)
        let command = BatteryHoldCommand.restore(expectedHoldID: hold.id)
        #expect(state.permits(command, at: now.addingTimeInterval(120)))
        #expect(!state.permits(command, at: now.addingTimeInterval(121)))
        #expect(!state.permits(.restore(expectedHoldID: hold.id + 1), at: now))
        let event = state.accept(.init(status: .reserveChanged, hold: nil, current: 45),
                                 command: command, previousHoldID: hold.id)
        #expect(event == nil)
        #expect(!state.isCurrent)
        #expect(state.response?.hold == nil)
    }

    @Test("Only a matching interrupted start produces a single confirmation", arguments: [true, false])
    func interrupted(matches: Bool) {
        var state = BatteryHoldState()
        state.recovery = .started(matches ? hold.id : hold.id + 1)
        state.requiresReserveChoice = true
        let response = BatteryHoldResponse(hold: hold, notice: nil)
        let event = state.reconcile(response)
        if case .started(let active) = event {
            #expect(matches && active.id == hold.id)
        } else {
            #expect(!matches)
        }
        #expect(state.requiresReserveChoice == !matches)
        #expect(state.reconcile(response) == nil)
    }

    @Test func readingStartedBeforeDepartureCannotClearRecheck() {
        let response = BatteryHoldResponse(hold: hold, notice: nil)
        var state = BatteryHoldState()
        let started = state.departures
        state.leave()
        state.confirm(response, asOf: started, at: hold.createdAt)
        #expect(state.needsRecheck)
        state.confirm(response, asOf: state.departures, at: hold.createdAt)
        #expect(!state.needsRecheck)
    }

    @Test func suspendedCommandRequiresRefresh() {
        var state = BatteryHoldState()
        state.pendingCommand = .park(.init())
        state.suspend()
        #expect(state.recovery == .refresh)
        #expect(!state.isSubmitting)
        #expect(!state.canReadSetupReserve)
    }

    @Test func rejectsForeignHoldsAndActiveCancellationNotices() {
        let response = BatteryHoldResponse(hold: hold, notice: nil)
        #expect(response.isValid(siteID: "home"))
        #expect(!response.isValid(siteID: "other"))
        #expect(!BatteryHoldResponse(hold: nil, notice: hold).isValid(siteID: "home"))
    }

    @Test func parkRequiresAnActiveHoldAtThisSite() {
        let command = BatteryHoldCommand.park(.init())
        let empty = BatteryHoldCommandResult(status: .succeeded, hold: nil, current: nil)
        let result = BatteryHoldCommandResult(status: .alreadyActive, hold: hold, current: nil)
        #expect(!empty.isValid(siteID: "home", command: command))
        #expect(result.isValid(siteID: "home", command: command))
        #expect(!result.isValid(siteID: "other", command: command))
        #expect(!result.isValid(siteID: "home", command: .dismiss))
    }

    @Test(arguments: [nil, -1, 0, 100, 101] as [Int?])
    func changedReserveOnlyAppliesToRestore(_ percent: Int?) {
        let result = BatteryHoldCommandResult(status: .reserveChanged, hold: nil, current: percent)
        let valid = percent == 0 || percent == 100
        #expect(result.isValid(siteID: "home", command: .restore(expectedHoldID: hold.id)) == valid)
        #expect(!result.isValid(siteID: "home", command: .park(.init())))
    }

    @Test func restoreEncodesConfirmedIdentity() throws {
        let data = try JSONEncoder().encode(BatteryHoldCommand.restore(expectedHoldID: 17))
        let payload = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
        #expect(payload["expectedHoldId"] as? Int == 17)
        #expect(payload["action"] as? String == "restore")
    }
}
