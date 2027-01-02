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

    static func hasTariff(_ known: Bool?, fallback: @autoclosure () -> String?) -> Bool {
        known ?? DashboardPresentation.hasActiveTariff(label: fallback())
    }

    func elevatedUsageKW(power: MobileLivePowerResponse?, unavailable: Bool,
                         day: EnergyFlowDay?, earlier: Bool, now: Date) -> Double? {
        guard authorized, !reconnect, selected == site, !unavailable, let power, power.siteID == site,
              let day, !earlier else { return nil }
        return BatteryHoldPresentation.elevatedUsageKW(
            day: day, liveWatts: power.live.loadPower, sampledAt: power.sources.liveStatusAt, now: now)
    }

    func chargeHistory(_ charge: BatteryHoldCharge?, day: EnergyFlowDay?, earlier: Bool) -> PowerSparkline? {
        guard authorized, selected == site, let charge, let day, !earlier else { return nil }
        return PowerSparklines.batteryCharge(day: day, currentCharge: charge.percent, currentChargeAt: charge.takenAt)
    }
}
