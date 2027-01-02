import Foundation
import PWUsageCore

/// An absent endpoint is still loading unless it has failed. A present endpoint
/// with no source timestamp is an unknown reading and participates in freshness.
struct HomeRefreshNotice {
    let banner: String?
    let missingEnergy: String

    init(
        power: MobileLivePowerResponse.Sources?, powerUnavailable: Bool,
        today: DashboardEndpointState<SiteTodayState>, todayThrough: Date?,
        timing: @autoclosure () -> ActiveLoadTiming?, bill: DashboardEndpointState<MobileBillResponse>,
        status: MobileHistoryRefreshStatus?, now: Date
    ) {
        var readings: [Date?] = []
        var energy: [Date?] = []
        if let power {
            readings += [power.liveStatusAt, power.stateOfChargeAt]
        } else if powerUnavailable {
            readings.append(nil)
        }
        if today.response != nil {
            energy.append(todayThrough)
            if let timing = timing() { energy.append(timing.energyDataThrough ?? todayThrough) }
        } else if today.isUnavailable {
            readings.append(nil)
        }
        if let response = bill.response {
            energy.append(response.sources.energyDataThrough)
        } else if bill.isUnavailable {
            readings.append(nil)
        }

        let outcome = DashboardPresentation.historyRefreshMessage(
            status, isUnavailable: today.isUnavailable, energySources: energy, now: now
        )
        missingEnergy = outcome ?? "Today’s totals will appear after the first energy sample is recorded."
        if let outcome {
            banner = outcome
        } else if DashboardPresentation.homeNeedsRefresh(
            readings, energySources: energy, awaitingEnergy: status == .awaitingData, now: now
        ) {
            banner = "Some readings are over an hour old or unavailable. Pull down to refresh."
        } else {
            banner = nil
        }
    }
}
