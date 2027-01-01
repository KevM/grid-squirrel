import Foundation
import Observation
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
}

@Observable
@MainActor
final class SavingsModel {
    typealias ComputeReport = @Sendable (
        SavingsScenarioDays, RatePeriodResolver, RatePeriodResolver, Int, Date, ComponentStarts
    ) -> SavingsReport

    private(set) var state: SavingsState = .notReady(.noTimeline)
    private var lastCacheKey: SavingsCacheKey?
    private var refreshGeneration: UInt64 = 0

    private let store: SolarHistoryStore
    private let computeReport: ComputeReport

    init(
        store: SolarHistoryStore = .shared,
        computeReport: @escaping ComputeReport = SavingsCalculator.compute
    ) {
        self.store = store
        self.computeReport = computeReport
    }

    @discardableResult
    func refresh(
        scope: SolarForecastSiteScope,
        timeline: SiteTariffsTimelineResponse?,
        billingDay: Int,
        now: Date = .now
    ) async -> SavingsState {
        refreshGeneration &+= 1
        let generation = refreshGeneration
        guard let timeline,
              !timeline.periods.isEmpty,
              let actual = RatePeriodResolver(timeline: timeline) else {
            lastCacheKey = nil
            state = .notReady(.noTimeline)
            return state
        }
        guard let reference = RatePeriodResolver(referenceOf: timeline) else {
            lastCacheKey = nil
            state = .notReady(.noReferencePlan)
            return state
        }
        let flowDays = try? await store.flowDays(scope: scope, from: .distantPast, to: now)
        guard generation == refreshGeneration else { return state }
        guard let flowDays, !flowDays.isEmpty else {
            lastCacheKey = nil
            state = .notReady(.flowsMissing)
            return state
        }

        let outcome = await computeInBackground(
            ComputeRequest(
                scope: scope,
                timeline: timeline,
                flowDays: flowDays,
                actual: actual,
                reference: reference,
                billingDay: billingDay,
                now: now
            )
        )
        guard generation == refreshGeneration else { return state }
        guard let (cacheKey, report) = outcome else {
            return state
        }

        lastCacheKey = cacheKey
        state = .ready(report)
        return state
    }

    func reset() {
        refreshGeneration &+= 1
        lastCacheKey = nil
        state = .notReady(.noTimeline)
    }

    private struct ComputeRequest {
        let scope: SolarForecastSiteScope
        let timeline: SiteTariffsTimelineResponse
        let flowDays: [EnergyFlowDay]
        let actual: RatePeriodResolver
        let reference: RatePeriodResolver
        let billingDay: Int
        let now: Date
    }

    private func computeInBackground(_ request: ComputeRequest) async -> (SavingsCacheKey, SavingsReport)? {
        let existingCacheKey = lastCacheKey
        let hasReadyState = if case .ready = state { true } else { false }
        let battery = request.timeline.battery
        let systemCosts = request.timeline.systemCosts
        let computeFn = computeReport

        return await Task.detached(priority: .utility) {
            let cacheKey = SavingsCacheKey(
                scope: request.scope, timeline: request.timeline, days: request.flowDays,
                billingDay: request.billingDay, now: request.now
            )
            if hasReadyState, cacheKey == existingCacheKey {
                return nil
            }
            let scenarios = SavingsScenarioFlows.build(
                days: request.flowDays,
                battery: battery,
                batteryStartOverride: systemCosts?.powerwall?.installDate
            )
            let starts = ComponentStarts.make(
                solarDay: systemCosts.map { $0.solar?.installDate ?? $0.siteInstalled },
                powerwallDay: systemCosts?.powerwall?.installDate ?? scenarios.batteryStartDay,
                timeZone: request.actual.siteTimeZone
            )
            let report = computeFn(
                scenarios, request.actual, request.reference, request.billingDay, request.now, starts
            )
            return (cacheKey, report)
        }.value
    }
}
