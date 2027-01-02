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
        let site: String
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
        return Lookup(site: site, generation: generation, request: id)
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

    /// The toolbar still tracks an active hold while another tab is visible.
    struct PollKey: Equatable {
        let site: String
        let selected: Bool
        let hasHold: Bool
    }

    static func pollKey(site: String, selectedSite: String, foreground: Bool,
                        selected: Bool, state: BatteryHoldState) -> PollKey? {
        let hasHold = state.response?.hold != nil
        guard foreground, site == selectedSite, selected || hasHold else { return nil }
        return PollKey(site: site, selected: selected, hasHold: hasHold)
    }

    enum Status { case interrupted, lastConfirmed, unavailable }

    var showsProgress: Bool { BatteryHoldPresentation.showsProgress(state) }

    func status(at now: Date) -> Status? {
        if state.awaitingInterruptedCommand, state.response != nil { return .interrupted }
        if showsProgress { return nil }
        guard state.response != nil else { return .unavailable }
        if !state.isSubmitting, !state.statusIsCurrent(at: now) { return .lastConfirmed }
        return nil
    }

    var showsContent: Bool {
        state.response != nil && (state.response?.hold != nil || BatteryHoldPresentation.showsSetup(state))
    }

    func reserveStatus(_ cache: SetupReserveCache, at date: Date) -> SetupReserveCache.Status {
        guard canReadReserve else { return .unavailable }
        return cache.status(site: site, generation: generation, at: date,
                            statusCurrent: state.statusIsCurrent(at: date))
    }

    func preview(charge: BatteryHoldCharge?, selection: Int) -> BatteryHoldSetupPreview? {
        guard let charge, showingSetup else { return nil }
        return BatteryHoldSetupPreview(charge: charge, requiresChoice: state.requiresReserveChoice,
                                       selection: selection)
    }
}
