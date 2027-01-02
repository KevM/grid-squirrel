import Foundation
import PWUsageBatterySaver
import Testing

struct BatterySaverRulesTests {
    struct ReserveBandCase {
        let charge: Double
        let target: Int
        let requiresChoice: Bool
    }

    @Test("Reserve planning matches every website boundary", arguments: [
        ReserveBandCase(charge: 0.0, target: 0, requiresChoice: false),
        ReserveBandCase(charge: 79.9, target: 79, requiresChoice: false),
        ReserveBandCase(charge: 80.0, target: 80, requiresChoice: false),
        ReserveBandCase(charge: 80.1, target: 80, requiresChoice: false),
        ReserveBandCase(charge: 85.0, target: 80, requiresChoice: false),
        ReserveBandCase(charge: 85.1, target: 100, requiresChoice: true),
        ReserveBandCase(charge: 94.9, target: 100, requiresChoice: true),
        ReserveBandCase(charge: 95.0, target: 100, requiresChoice: false),
        ReserveBandCase(charge: 100.0, target: 100, requiresChoice: false)
    ])
    func reserveBands(_ sample: ReserveBandCase) throws {
        let plan = try #require(BatteryHoldReservePlan.make(stateOfCharge: sample.charge))
        #expect(plan.target == sample.target)
        #expect(plan.requiresChoice == sample.requiresChoice)
    }

    @Test("Invalid charge cannot enable a hold", arguments: [-1.0, 101.0, Double.nan, Double.infinity])
    func invalidCharge(_ charge: Double) {
        #expect(BatteryHoldReservePlan.make(stateOfCharge: charge) == nil)
    }

    @Test("Timer bounds and payload omission are explicit")
    func choices() throws {
        #expect(BatteryHoldChoice(mode: .timer, durationHours: 0).isValid == false)
        #expect(BatteryHoldChoice(mode: .timer, durationHours: 25).isValid == false)
        #expect(BatteryHoldChoice(mode: .timer, durationHours: 24).isValid)
        let data = try JSONEncoder().encode(BatteryHoldCommand.park(.init(mode: .auto)))
        let json = try #require(JSONSerialization.jsonObject(with: data) as? [String: String])
        #expect(json == ["action": "park", "mode": "auto"])
    }
}
