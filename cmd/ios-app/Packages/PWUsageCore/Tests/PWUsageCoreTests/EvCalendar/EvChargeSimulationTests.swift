import PWUsageCore
import Testing

struct EvChargeSimulationTests {
    @Test func independentUndo() {
        var state = EvChargeSimulation()
        let moved = EvChargeEdit(sessionKey: "A", gapKey: "home")
        let other = EvChargeEdit(sessionKey: "B", gapKey: "later")
        state.apply(moved)
        state.apply(EvChargeEdit(sessionKey: "A"))
        state.apply(other)
        state.undo("A")
        #expect(state.edits == [moved, other])
        state.undo("A")
        #expect(state.edits == [other])
        state = EvChargeSimulation()
        #expect(state.edits.isEmpty)
    }
}
