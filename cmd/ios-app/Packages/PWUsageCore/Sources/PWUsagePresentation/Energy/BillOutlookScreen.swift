import Foundation
import PWUsageCore

/// A single evaluation supplies the estimate, chart, and savings suggestion for this minute.
struct BillOutlookScreen {
    enum Projection: Equatable {
        case none, pending
        case amount(Double, label: String)
    }

    let result: BillOutlook.ProjectionResult
    let projection: Projection
    let fillFraction: Double?
    let basis: String?
    let daysLeft: String?
    let savingsMove: BillSavingsMove?
    let chartHistory: BillOutlookHistory?
    let showsForecastUnavailable: Bool

    @MainActor
    init(history: BillOutlookHistory?, context: LoadTimingForecastEstimator.PlanningContext?,
         forecast: [SolarForecastInterval], now: Date, cycleEnd: Date, soFar: Double?,
         timeZone: String, unavailable: Bool, waiting: Bool, cache: BillOutlookProjectionCache) {
        let pending = !unavailable && waiting
        let evaluation: BillOutlook.ProjectionResult
        if let history, let context, context.timeZone == timeZone, !unavailable, !pending {
            evaluation = cache.result(history: history, context: context, forecast: forecast, now: now,
                                      cycleEnd: cycleEnd)
        } else {
            evaluation = .empty
        }
        result = evaluation
        chartHistory = history.flatMap { $0.points.isEmpty ? nil : $0 }
        showsForecastUnavailable = chartHistory?.complete == true && evaluation.points.isEmpty && !pending
        let remaining = BillOutlookPresentation.daysLeft(now: now, end: cycleEnd, timeZone: timeZone)
        daysLeft = remaining.map(BillOutlookPresentation.daysLeftLabel)
        savingsMove = BillOutlookPresentation.savingsMove(
            projected: evaluation.points, remaining: history?.tariffTimeline ?? [],
            cycleEnd: cycleEnd, daysLeft: remaining)
        if let end = evaluation.points.last {
            projection = .amount(end.estimatedCost, label: BillOutlookPresentation.projectionLabel(
                projectedEnd: end.date, cycleEnd: cycleEnd, timeZone: timeZone))
            fillFraction = soFar.flatMap {
                BillOutlookPresentation.fillFraction(soFar: $0, projected: end.estimatedCost)
            }
            basis = BillOutlookPresentation.projectionBasis(
                usesSolar: evaluation.usesSolar, usesHistory: evaluation.usesHistory)
        } else {
            projection = pending ? .pending : .none
            fillFraction = pending ? 0 : nil
            basis = nil
        }
    }
}
