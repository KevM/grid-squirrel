import Foundation
import PWUsageCore

extension SolarForecastModel {
    /// Unknown status stays on history until the server confirms the site's history availability.
    var usesAutomaticForecast: Bool { historySync != nil && historyEnabled && layoutStatus != .disabled }

    /// Only the first lookup blocks the estimate. On subsequent tab visits, keep pricing
    /// from history while the forecast refreshes in the background.
    var consumerConnection: SolarForecastConnectionState {
        if publication != nil { return .ready }
        if hasSettled { return .notConnected }
        if isPending || (layoutStatus == nil && connection == .checking) {
            return .checking
        }
        return .notConnected
    }

    var intervals: [SolarForecastInterval]? {
        publication?.intervals
    }

    var fetchedAt: Date? {
        publication?.fetchedAt
    }

    /// The batch that prices the bill at `now`, or empty when none is usable.
    func pricingForecastIntervals(at now: Date) -> [SolarForecastInterval] {
        guard LoadTimingForecastPresentation.forecastPrices(
            state: state, fetchedAt: fetchedAt, now: now
        ) else { return [] }
        return intervals ?? []
    }

    /// Whether the bill should wait rather than show a partial projection: nothing has
    /// finished loading for this site yet, or a reload is replacing a batch too old to price.
    func billProjectionIsPending(at now: Date) -> Bool {
        guard hasSettled else { return true }
        return state == .loadingWithBasic && !LoadTimingForecastPresentation.forecastPrices(
            state: state, fetchedAt: fetchedAt, now: now
        )
    }

    /// Shown wherever an automatic forecast is in use.
    var attribution: String? {
        guard let descriptor = publication?.descriptor, descriptor.requirement == .detectedLayout else {
            return nil
        }
        return descriptor.attribution
    }

    /// Consumers pass the result of their actual projection, rather than the existence
    /// of cached intervals, so history-only fallbacks never claim weather provenance.
    func attributionDescriptor(usesSolar: Bool) -> SolarForecastProviderDescriptor? {
        guard usesSolar, let publication,
              publication.descriptor.requirement == .detectedLayout else { return nil }
        return publication.descriptor
    }

    /// The automatic forecast's view of this site, for Smart Shift's "Copy diagnostics".
    func diagnostics() -> SmartShiftDiagnostics.SolarForecast? {
        guard scope != nil else { return nil }
        var diagnostics = SmartShiftDiagnostics.SolarForecast(
            publication: publication, now: now(),
            recommendationUsable: publication != nil,
            lastErrorDescription: nil,
            lastRefresh: attempt?.outcome,
            unavailableCause: unavailableCause,
            connection: consumerConnection, state: state,
            unavailableReason: unavailableReason
        )
        diagnostics.automaticProviderID = attempt?.providerID?.rawValue
        diagnostics.automaticRefreshOutcome = attempt.map { "\($0.outcome)" }
        diagnostics.automaticDiagnostic = attempt?.diagnostic
        diagnostics.source = publication.map { SmartShiftForecastSource(publication: $0, now: now()) }
        return diagnostics
    }
}
