import Foundation
import PWUsageCore

extension SolarForecastModel {
    /// Household usage is useful even when the bill or weather is unavailable.
    /// Start the history read alongside planning only if the provider can run.
    func loadAutomatic(
        scope: SolarForecastSiteScope, status: MobileSolarLayoutResponse?, manual: Bool,
        operation: Int, planning: @MainActor () async -> PlanningInput
    ) async {
        connection = .notConnected
        unavailableCause = nil
        state = publication == nil ? .basic : .loadingWithBasic
        guard let service = forecastService, let site = AutomaticSolarSite(scope: scope, status: status) else {
            clearAutomaticPublication()
            await loadPattern(operation: operation, planning: planning)
            return
        }
        async let actuals = solarActuals(scope: scope, operation: operation)
        let input = await planning()
        guard isCurrent(operation) else { return }
        householdPattern = input.context
        switch input.resolve(for: scope.siteID) {
        case .unavailable(let reason):
            fail(reason)
        case .ready(let context, let zone):
            let hours = await actuals
            guard isCurrent(operation), historyEnabled else { return }
            guard let request = site.request(at: now(), timeZone: zone, manual: manual) else {
                fail(.forecastNotUsable)
                return
            }
            let result = await service.publicationAttempt(for: request, actuals: hours)
            guard isCurrent(operation), historyEnabled else { return }
            publish(result, context: context)
        }
    }

    func loadPattern(operation: Int, planning: @MainActor () async -> PlanningInput) async {
        connection = .notConnected
        let outcome = await planning()
        guard isCurrent(operation) else { return }
        householdPattern = outcome.context
    }

    private func publish(
        _ result: SolarForecastPublicationAttempt, context: LoadTimingForecastEstimator.PlanningContext
    ) {
        guard let publication = result.publication else {
            fail(.forecastNotUsable, attempt: result)
            return
        }
        attempt = result
        loadPlanningContext = context
        unavailableReason = nil
        unavailableCause = nil
        state = .enhanced
        self.publication = publication
    }

    private func fail(_ reason: SolarForecastUnavailableReason, attempt: SolarForecastPublicationAttempt? = nil) {
        unavailableReason = reason
        unavailableCause = attempt?.unavailableCause
        self.attempt = attempt
        loadPlanningContext = nil
        state = .failedWithBasic
        publication = nil
    }

    func clearAutomaticPublication() {
        unavailableReason = nil
        unavailableCause = nil
        attempt = nil
        loadPlanningContext = nil
        state = .basic
        publication = nil
    }

    /// Measured hourly solar is optional. A failed history read leaves the
    /// forecast uncorrected and never makes a forecast for another site valid.
    private func solarActuals(scope: SolarForecastSiteScope, operation: Int) async -> [MobileSolarActualsHour]? {
        guard isCurrent(operation), historyEnabled else { return nil }
        let isStale = (try? await history.isSynced(scope: scope, within: 86_400, now: now())) != true
        guard isCurrent(operation), historyEnabled else { return nil }
        if isStale {
            _ = await historySync?.sync(scope: scope)
        }
        guard isCurrent(operation), historyEnabled else { return nil }
        let hours = try? await history.hourlyActuals(scope: scope, now: now())
        return hours?.isEmpty == true ? nil : hours
    }
}
