import Foundation
import PWUsageCore

struct SolarHealthDetails {
    let report: SolarHealthReport

    static func potential(_ pva: SolarHealthReport.PotentialVsActual) -> String {
        let expected = pva.expectedKwh.formatted(.number.precision(.fractionLength(1)))
        let actual = pva.actualKwh.formatted(.number.precision(.fractionLength(1)))
        return "\(actual) / \(expected) kWh"
    }

    var shading: String {
        let value: String
        if !report.shading.isShaded {
            value = "None detected"
        } else {
            let seasons = Array(Set(report.shading.entries.map(\.season.capitalizedName))).sorted()
            let joined = seasons.joined(separator: ", ")
            value = report.shading.hasGrowth ? "\(joined) (grown)" : joined
        }
        return value
    }

    var dirt: String {
        let value: String
        if report.dirtLevel.isActive, let loss = report.dirtLevel.currentLossPercent {
            value = "About \(loss.formatted(.number.precision(.fractionLength(1))))% loss"
        } else if let recovered = report.dirtLevel.lastRecoveredDay {
            value = "Clean · recovered \(recovered)"
        } else {
            value = "Clean"
        }
        return value
    }

    var change: String {
        let change = report.changeOverTime
        let value: String
        if change.hasEnoughHistoryForTrend {
            if let rate = change.agingPercentPerYear {
                let sign = rate >= 0 ? "+" : ""
                value = "\(sign)\(rate.formatted(.number.precision(.fractionLength(1))))% / yr"
            } else {
                value = "\(change.years.count) years loaded"
            }
        } else {
            value = "Needs more history"
        }
        return value
    }
}

struct SolarHistorySummary {
    let report: SolarHealthReport
    let healthResult: SolarHealthInspection?
    let loadedBack: String?
    let snapshot: SolarAnalysisSnapshot?

    var headlineValue: String {
        let resultDays = healthResult?.years.reduce(0) { $0 + $1.clearDays }
        let clearCount = resultDays ?? report.dailyRatios.count
        return "\(clearCount) clear \(clearCount == 1 ? "day" : "days")"
    }

    var detailParts: [String] {
        var parts: [String] = []
        if let from = snapshot?.historyFrom, let through = snapshot?.historyThrough {
            parts.append("\(FullHistoryPresentation.format(from)) – \(FullHistoryPresentation.format(through))")
        } else if let back = loadedBack {
            parts.append("Back to \(FullHistoryPresentation.format(back))")
        } else if !report.changeOverTime.years.isEmpty {
            let count = report.changeOverTime.years.count
            parts.append("\(count) \(count == 1 ? "year" : "years")")
        }
        if let precipDays = healthResult?.precipitationDays, precipDays > 0 {
            parts.append("\(precipDays) rain/snow \(precipDays == 1 ? "day" : "days")")
        }
        if let through = snapshot?.weatherThrough {
            parts.append("Weather through \(FullHistoryPresentation.format(through))")
        }
        if snapshot?.weatherComplete == false { parts.append("Weather history is incomplete") }
        return parts
    }
}
