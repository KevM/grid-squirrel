import Foundation
import PWUsageCore

/// Capture the sheet's site and hold together so delayed actions cannot affect a replacement.
struct BatterySaverScreen {
    struct Target: Equatable {
        let site: String
        let generation: Int
        let holdID: Int?
    }

    struct Lookup: Equatable {
        let generation: Int
        let request: UUID
    }

    let state: BatteryHoldState
    let site: String
    let selected: String?
    let generation: Int
    let authorized: Bool
    let reconnect: Bool

    var target: Target { Target(site: site, generation: generation, holdID: state.response?.hold?.id) }
    var showingSetup: Bool { state.response != nil && state.response?.hold == nil }
    var canReadReserve: Bool { authorized && !reconnect && selected == site }

    func accepts(_ previous: Target) -> Bool {
        selected == site && previous == target
    }

    func canShowActivity(holdID: Int, now: Date) -> Bool {
        selected == site && target.holdID == holdID && BatteryHoldPresentation.isConfirmed(state, at: now)
    }

    /// A restore publishes idle setup before reconciliation finishes. Wait until it settles.
    func lookup(active: Bool, id: UUID) -> Lookup? {
        guard state.canReadSetupReserve, active, canReadReserve else { return nil }
        return Lookup(generation: generation, request: id)
    }

    func height(accessibility: Bool, largeText: Bool) -> CGFloat? {
        guard !accessibility, state.response?.notice == nil, state.failure == nil else { return nil }
        return largeText ? 600 : 520
    }
}
