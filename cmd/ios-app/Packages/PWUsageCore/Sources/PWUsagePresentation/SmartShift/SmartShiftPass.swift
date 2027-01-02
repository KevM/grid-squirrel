import Foundation
import PWUsageCore

/// Everything one body pass worked out for the open job and the menu's other jobs.
struct SmartShiftPass {
    let job: LoadProfile
    let priced: SmartShiftPricedJob
    /// Every job's answer, for the title menu.
    let answers: [String: SmartShiftAnswer]
    /// The estimate's screen; nil while a server plan answers, since the estimate wasn't run.
    let screen: SmartShiftScreen?
    /// This job's on-device estimate and screen, run now if the page didn't need them. The details sheet
    /// asks, for its notes and diagnostics.
    let onDevice: () -> (evaluation: SmartShiftEvaluation, screen: SmartShiftScreen)
    let timing: LoadTiming
    let now: Date
    let billingCycleEnd: Date
    /// What the pass was offered, kept so "Copy diagnostics" can record it.
    let diagnostics: Diagnostics

    struct Diagnostics {
        let balanceSourceTime: Date?
        let intervals: [SolarForecastInterval]?
        let context: LoadTimingForecastEstimator.PlanningContext?
    }

    var verdict: SmartShiftVerdict? { screen.flatMap(Self.verdict) }

    static func verdict(_ screen: SmartShiftScreen) -> SmartShiftVerdict? {
        if case let .verdict(verdict) = screen.content { verdict } else { nil }
    }

    /// Price the menu once. Diagnostics can still ask for the estimate behind a server answer.
    static func make(job: LoadProfile, jobs: [LoadProfile], pricing: SmartShiftJobPricing,
                     diagnostics: Diagnostics) -> Self? {
        let priced = pricing.priceAll(jobs)
        guard let selected = priced[job.id] else { return nil }
        let refreshUnavailable = pricing.refreshUnavailable
        func makeScreen(_ evaluation: SmartShiftEvaluation) -> SmartShiftScreen {
            SmartShiftPresentation.make(
                profile: job, result: evaluation.result, forecast: evaluation.forecast,
                refreshUnavailable: refreshUnavailable, inputs: pricing.screen)
        }
        let screen = selected.evaluation.map(makeScreen)
        return SmartShiftPass(
            job: job, priced: selected, answers: priced.compactMapValues(\.answer), screen: screen,
            onDevice: {
                let evaluation = selected.evaluation ?? pricing.evaluate(job)
                return (evaluation, screen ?? makeScreen(evaluation))
            },
            timing: pricing.screen.timing, now: pricing.now, billingCycleEnd: pricing.screen.billingCycleEnd,
            diagnostics: diagnostics)
    }

    func menuAnswers(displaying answer: SmartShiftAnswer?) -> [String: SmartShiftAnswer] {
        var result = answers
        if let answer { result[job.id] = answer }
        return result
    }
}
