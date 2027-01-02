import Foundation
import PWUsageCore

enum SavingsNotReadyReason: Equatable, Sendable {
    case flowsMissing
    case noTimeline
    case noReferencePlan
    case serverPending
    case serverUnavailable
    case repricing
}

enum SavingsState: Equatable, Sendable {
    case notReady(SavingsNotReadyReason)
    case ready(SavingsReport)
    case server(SolarAnalysisSnapshot.Savings)

    var cycle: SavingsFigures? {
        switch self {
        case .ready(let report): report.cycle
        case .server(let report): report.cycle
        case .notReady: nil
        }
    }

    func payback(costs: SystemCostsDTO?, change: SolarHealthReport.ChangeOverTime?,
                 timeZone: TimeZone, now: Date) -> PaybackResult? {
        switch self {
        case .server(let report): report.payback
        case .ready(let report):
            costs.flatMap { PaybackCalculator.compute(
                report: report, costs: $0, change: change, timeZone: timeZone, now: now
            ) }
        case .notReady: nil
        }
    }
}
