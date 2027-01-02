import Foundation
import PWUsageCore

/// Shared inputs for the savings section, payback and the system costs editor.
struct SolarSystemFinances {
    let timeline: SiteTariffsTimelineResponse?
    let bill: MobileBillResponse?
    let snapshot: SolarAnalysisSnapshot?
    let usesServer: Bool
    let savings: SavingsState

    var timeZone: TimeZone {
        let identifier = timeline?.timezone ?? bill?.site.timezone ?? ""
        return TimeZone(identifier: identifier) ?? .current
    }

    var currency: String {
        snapshot?.currency ?? timeline?.currency ?? bill?.currentBill.currency ?? "USD"
    }

    var batteryStartDay: String? {
        if usesServer { return snapshot?.savings?.batteryStartDay }
        guard case .ready(let report) = savings else { return nil }
        return report.batteryStartDay
    }

    var hasPowerwall: Bool {
        timeline?.battery != nil || batteryStartDay != nil || timeline?.systemCosts?.powerwall != nil
    }

    /// Unknown until the timeline loads.
    var hasRatePlans: Bool? { timeline.map { !$0.periods.isEmpty } }

    var fixedPlanNote: String? {
        RateEstimatesPresentation.fixedPlanMayBeOutdatedNote(
            timeline?.estimates, referencePeriods: timeline?.referencePeriods ?? [], periods: timeline?.periods ?? [])
    }

    func coverage(_ access: HistoryAccess?) -> SavingsHistoryCoverage {
        if let snapshot { return SavingsHistoryCoverage(snapshot: snapshot) }
        guard case .ready(let report) = savings else { return .complete }
        return SavingsHistoryCoverage(firstStoredDay: report.firstStoredDay, fullHistory: access)
    }
}
