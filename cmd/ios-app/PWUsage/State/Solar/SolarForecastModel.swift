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

    typealias PlanningInput = SolarForecastPlanningInput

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

    func isCurrent(_ operation: Int) -> Bool {
        operation == generation && !Task.isCancelled
    }
}
