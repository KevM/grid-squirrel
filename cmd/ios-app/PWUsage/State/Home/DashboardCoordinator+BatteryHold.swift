import Foundation
import PWUsageCore

extension DashboardCoordinator: BatteryHoldSession {
    var isBatteryHoldSheetPresented: Bool {
        get { presentedSheet == .batteryHold }
        set {
            if newValue {
                presentedSheet = .batteryHold
            } else if presentedSheet == .batteryHold {
                presentedSheet = nil
            }
        }
    }

    func reportBatteryHold(_ confirmation: BatteryHoldConfirmation, siteID: String) {
        let timeZone = today.response?.timeZone.identifier ?? bill.response?.site.timezone
            ?? activeTariffTimeline?.timezone ?? siteStore?.metadata(siteID: selectedSiteID)?.timezone
        batteryHoldActivityObserver?.batteryHoldConfirmed(confirmation, siteID: siteID, timeZone: timeZone)
    }

    func batteryHoldStateOfCharge(at date: Date) -> Double? {
        batteryHoldCharge(at: date)?.percent
    }

    func batteryHoldCharge(at date: Date) -> BatteryHoldCharge? {
        if let response = power.response, response.siteID == selectedSiteID, !power.isUnavailable {
            return BatteryHoldCharge(
                response.stateOfCharge, takenAt: response.sources.stateOfChargeAt, now: date
            )
        }
        guard !today.isUnavailable, let summary = todaySummary else { return nil }
        return BatteryHoldCharge(summary.latestBatterySoc, takenAt: summary.latestBatterySocAt, now: date)
    }

    func batteryHoldSignInRequired() {
        authenticationInvalidated()
        isForeground = false
        stopTimer()
    }

    func batteryHoldRequiresReconnect(commandPermission: Bool) {
        if commandPermission { requiresTeslaCommandReauthorization = true }
        requiresTeslaReconnect = true
    }
}

struct BatteryHoldCharge {
    let percent: Double
    let takenAt: Date

    init?(_ reported: Double?, takenAt: Date?, now: Date) {
        guard let takenAt, let percent = MobileLivePowerResponse.validatedStateOfCharge(
            reported, takenAt: takenAt, now: now
        ) else { return nil }
        self.percent = percent
        self.takenAt = takenAt
    }
}
