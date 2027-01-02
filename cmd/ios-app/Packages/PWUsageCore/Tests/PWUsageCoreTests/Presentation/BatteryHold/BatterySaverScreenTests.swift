import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

struct BatterySaverScreenTests {
    private let now = Date(timeIntervalSinceReferenceDate: 813751200)

    private func screen(hold: BatteryHold? = nil, selected: String = "home", generation: Int = 1,
                        authorized: Bool = true, reconnect: Bool = false,
                        submitting: Bool = false) -> BatterySaverScreen {
        var state = BatteryHoldState()
        state.confirm(.init(hold: hold, notice: nil), asOf: 0, at: now)
        if submitting { state.pendingCommand = .dismiss }
        return BatterySaverScreen(state: state, site: "home", selected: selected, generation: generation,
                                  authorized: authorized, reconnect: reconnect)
    }

    @Test("Delayed commands require the same home, session and hold")
    func targeting() throws {
        let active = screen(hold: try BatteryHoldFixture.hold())
        #expect(active.accepts(active.target))
        #expect(!screen().accepts(active.target))
        #expect(!screen(generation: 2).accepts(screen().target))
        #expect(!screen(selected: "other").accepts(screen().target))
        #expect(active.canShowActivity(holdID: 1, now: now))
        #expect(!active.canShowActivity(holdID: 2, now: now))
        #expect(!active.canShowActivity(holdID: 1, now: now.addingTimeInterval(86400)))
    }

    @Test("Only active, verified and settled setup reads reserve")
    func setup() throws {
        let id = UUID()
        #expect(screen().lookup(active: true, id: id)?.request == id)
        #expect(screen().lookup(active: false, id: id) == nil)
        for blocked in [screen(authorized: false), screen(reconnect: true), screen(selected: "other"),
                        screen(submitting: true), screen(hold: try BatteryHoldFixture.hold())] {
            #expect(blocked.lookup(active: true, id: id) == nil)
        }
    }

    @Test("Accessibility text uses the full height")
    func sheet() {
        #expect(screen().height(accessibility: true, largeText: true) == nil)
        #expect(screen().height(accessibility: false, largeText: false) == 520)
        #expect(screen().height(accessibility: false, largeText: true) == 600)
    }
}
