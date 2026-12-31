@testable import PWUsage
import Testing

struct SmartShiftTimelineTests {
    @Test func oneSelection() {
        var state = SmartShiftTimelineState()
        state.select("trip")
        state.select("charge")
        #expect(state.selected == "charge")
        state.fold("today", keys: ["charge"])
        #expect(state.selected == nil)
        #expect(state.folded.contains("today"))
        state.select("trip")
        state.reconcile(keys: ["new"])
        #expect(state.selected == nil)
    }

    @Test func gauge() {
        #expect(SmartShiftGauge.tone(19, floor: 20) == .low)
        #expect(SmartShiftGauge.tone(20, floor: 20) == .near)
        #expect(SmartShiftGauge.tone(25, floor: 20) == .near)
        #expect(SmartShiftGauge.tone(26, floor: 20) == .normal)
        #expect(SmartShiftGauge.position(0, width: 70) == 5)
        #expect(SmartShiftGauge.position(25, width: 70) == 20)
        #expect(SmartShiftGauge.position(120, width: 70) == 65)
    }

    @MainActor @Test func swipeLeavesScrollingAlone() {
        #expect(SmartShiftTripCard.isSwipe(.init(width: -75, height: 9)))
        #expect(!SmartShiftTripCard.isSwipe(.init(width: -40, height: 70)))
        #expect(!SmartShiftTripCard.isSwipe(.init(width: 20, height: 5)))
    }
}
