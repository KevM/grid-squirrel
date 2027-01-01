import Foundation
import Observation
import PWUsageCore

/// Foreground forecast shared by Home, Day, Smart Shift, Bill and solar settings.
@MainActor
@Observable
final class SolarForecastModel {
    let forecastService: (any SolarForecastServing)?
    let history: SolarHistoryStore
    let historySync: SolarHistorySync?
    let records: any SolarLayoutRecordSource
    let solarSetup: ServerSolarLayoutRecords?
    let now: () -> Date
    @ObservationIgnored var onPublication: (([SolarForecastInterval]) -> Void)?

    var state: SolarForecastEnhancementState = .basic
    var connection: SolarForecastConnectionState = .checking
    var unavailableCause: SolarForecastUnavailableCause?
    var unavailableReason: SolarForecastUnavailableReason?
    var loadPlanningContext: LoadTimingForecastEstimator.PlanningContext?
    /// Also available when only history can be used.
    var householdPattern: LoadTimingForecastEstimator.PlanningContext?
    var layoutStatus: MobileSolarLayoutResponse?
    var attempt: SolarForecastPublicationAttempt?
    var publication: SolarForecastPublication? {
        didSet {
            if oldValue != publication { onPublication?(publication?.intervals ?? []) }
        }
    }
    var source: SolarForecastProviderID? { publication?.descriptor.id }

    private(set) var generation = 0
    private(set) var isPending = false
    private(set) var hasSettled = false
    var historyEnabled = true
    var layoutInvalidated = false
    var lookupGeneration: Int?
    var visibleSolarSurfaces: Set<SolarForecastSurface> = []
    var isVisible: Bool { !visibleSolarSurfaces.isEmpty }
    private(set) var scope: SolarForecastSiteScope?

    init(scope: SolarForecastSiteScope?, service: (any SolarForecastServing)?,
         history: SolarHistoryStore, historySync: SolarHistorySync?,
         records: any SolarLayoutRecordSource, solarSetup: ServerSolarLayoutRecords?, now: @escaping () -> Date) {
        self.scope = scope
        forecastService = service
        self.history = history
        self.historySync = historySync
        self.records = records
        self.solarSetup = solarSetup
        self.now = now
    }

    func reset(scope: SolarForecastSiteScope?, connection: SolarForecastConnectionState) {
        invalidate()
        self.scope = scope
        self.connection = connection
        hasSettled = false
        historyEnabled = true
        layoutInvalidated = false
        layoutStatus = nil
        householdPattern = nil
        clearAutomaticPublication()
    }

    func invalidate() {
        generation += 1
        finishPendingLoad()
    }

    private func finishPendingLoad() {
        // A cancelled reload never replaces the previous batch. Its age still gates pricing.
        if state == .loadingWithBasic { state = publication == nil ? .basic : .enhanced }
        isPending = false
        lookupGeneration = nil
    }

    enum Purpose { case planning, forecastOnly }

    struct PlanningInput {
        let context: LoadTimingForecastEstimator.PlanningContext?
        let unavailableReason: SolarForecastUnavailableReason?
        let billSucceeded: Bool
        let billSiteID: String?
        let billTimeZone: String?
    }

    func refresh(
        purpose: Purpose, manual: Bool,
        planning: (@MainActor () async -> PlanningInput)?
    ) async {
        guard !Task.isCancelled else { return }
        invalidate()
        let operation = generation
        isPending = true
        defer {
            if operation == generation {
                finishPendingLoad()
                if !Task.isCancelled { hasSettled = true }
            }
        }
        guard purpose != .planning || planning != nil else {
            state = .basic
            connection = .notConnected
            return
        }
        guard let scope else {
            state = .basic
            if purpose == .planning, let planning {
                layoutStatus = .disabled
                await loadPattern(operation: operation, planning: planning)
            }
            return
        }
        let status = await lookupLayout(siteID: scope.siteID, operation: operation)
        guard isCurrent(operation) else { return }
        guard let planning else {
            clearAutomaticPublication()
            return
        }
        guard historySync != nil, status != .disabled else {
            clearAutomaticPublication()
            if purpose == .planning { await loadPattern(operation: operation, planning: planning) }
            return
        }
        await loadAutomatic(scope: scope, status: status, manual: manual, operation: operation, planning: planning)
    }

    private func loadAutomatic(
        scope: SolarForecastSiteScope, status: MobileSolarLayoutResponse?, manual: Bool,
        operation: Int, planning: @MainActor () async -> PlanningInput
    ) async {
        connection = .notConnected
        unavailableCause = nil
        state = publication == nil ? .basic : .loadingWithBasic
        guard let service = forecastService,
              case .enabled(let location?, let layout?, _) = status else {
            clearAutomaticPublication()
            await loadPattern(operation: operation, planning: planning)
            return
        }
        async let actuals = solarActuals(scope: scope, operation: operation)
        let outcome = await planning()
        guard isCurrent(operation) else { return }
        householdPattern = outcome.context
        guard let context = outcome.context, outcome.billSucceeded, outcome.billSiteID == scope.siteID,
              outcome.billTimeZone == context.timeZone,
              let timeZone = TimeZone(identifier: context.timeZone) else {
            clearAutomaticPublication()
            let failure: SolarForecastUnavailableReason = outcome.context == nil
                ? .contextUnavailable : .siteMismatch
            unavailableReason = outcome.unavailableReason ?? (outcome.billSucceeded ? failure : .billUnavailable)
            state = .failedWithBasic
            return
        }
        let hours = await actuals
        guard isCurrent(operation), historyEnabled else { return }
        let request = solarRequest(scope: scope, timeZone: timeZone, layout: layout, location: location, manual: manual)
        let result = await service.publicationAttempt(for: request, actuals: hours)
        guard isCurrent(operation), historyEnabled else { return }
        guard let publication = result.publication else {
            clearAutomaticPublication()
            attempt = result
            unavailableReason = .forecastNotUsable
            unavailableCause = result.unavailableCause
            state = .failedWithBasic
            return
        }
        attempt = result
        self.publication = publication
        loadPlanningContext = context
        unavailableReason = nil
        state = .enhanced
    }

    func isCurrent(_ operation: Int) -> Bool {
        operation == generation && !Task.isCancelled
    }

    private func loadPattern(operation: Int, planning: @MainActor () async -> PlanningInput) async {
        connection = .notConnected
        let outcome = await planning()
        guard isCurrent(operation) else { return }
        householdPattern = outcome.context
    }

    private func solarRequest(
        scope: SolarForecastSiteScope,
        timeZone: TimeZone,
        layout: SolarLayout,
        location: SolarHomeLocation,
        manual: Bool
    ) -> SolarForecastRequest {
        let start = now()
        let end = SiteTimeZone(timeZone).startOfDay(addingDays: 2, to: start)
        return SolarForecastRequest(
            scope: scope, siteTimeZone: timeZone, window: DateInterval(start: start, end: max(start, end)),
            manual: manual, layout: layout, location: location, automaticOnly: true
        )
    }

    func clearAutomaticPublication() {
        unavailableReason = nil
        unavailableCause = nil
        attempt = nil
        publication = nil
        loadPlanningContext = nil
        state = .basic
    }

    // MARK: Actuals

    /// Measured hourly solar for correction, derived from local history. `nil` when disabled or failed,
    /// which means the forecast is published uncorrected.
    private func solarActuals(scope: SolarForecastSiteScope, operation: Int) async -> [MobileSolarActualsHour]? {
        guard isCurrent(operation), historyEnabled else { return nil }
        let isStale = (try? await history.isSynced(scope: scope, within: 86_400, now: now())) != true
        guard isCurrent(operation) else { return nil }
        if isStale {
            _ = await historySync?.sync(scope: scope)
        }
        guard isCurrent(operation), historyEnabled else { return nil }
        let hours = try? await history.hourlyActuals(scope: scope, now: now())
        return hours?.isEmpty == true ? nil : hours
    }
}
