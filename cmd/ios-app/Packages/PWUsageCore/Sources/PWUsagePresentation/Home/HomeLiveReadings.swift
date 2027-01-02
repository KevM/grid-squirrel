import Foundation
import PWUsageCore

/// The card and compact scoreboard must agree about charge and flow, even for cached readings.
struct HomeLiveReadings {
    let flow: DashboardPresentation.PowerFlow
    let charge: Double?
    let isCurrent: Bool
    private let verified: Bool

    init(power: MobileLivePowerResponse, unavailable: Bool, verified: Bool, now: Date) {
        self.verified = verified
        flow = DashboardPresentation.powerFlow(.init(
            solarPower: power.live.solarPower, loadPower: power.live.loadPower,
            batteryPower: power.live.batteryPower, gridPower: power.live.gridPower,
            sourceTime: power.sources.liveStatusAt, isUnavailable: unavailable
        ), now: now)
        charge = MobileLivePowerResponse.validatedStateOfCharge(
            power.stateOfCharge, takenAt: power.sources.stateOfChargeAt, now: now
        )
        isCurrent = verified && !unavailable
            && DashboardPresentation.liveFreshnessNotice(power.sources.liveStatusAt, now: now) == nil
    }

    func scoreboard(needsConnection: Bool, phase: HomeCardPhase) -> DashboardPresentation.LiveScoreboard? {
        guard verified, !needsConnection, phase == .loaded else { return nil }
        return DashboardPresentation.liveScoreboard(flow: flow, stateOfCharge: charge)
    }
}
