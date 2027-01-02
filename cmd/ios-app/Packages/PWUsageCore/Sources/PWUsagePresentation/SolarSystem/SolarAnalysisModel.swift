import Foundation
import Observation
import PWUsageCore

protocol SolarAnalysisAPI: Sendable {
    func fetchSolarAnalysis(siteID: String) async throws -> SolarAnalysisSnapshot?
}

enum SolarAnalysisState: Equatable {
    case pending
    case failed
    case ready(SolarAnalysisSnapshot)

    var snapshot: SolarAnalysisSnapshot? {
        guard case .ready(let snapshot) = self else { return nil }
        return snapshot
    }
}

/// Shared server snapshot for Bill, Solar System and Settings. A screen owns its
/// polling loop, while a refresh belongs to the current account and home.
@MainActor
@Observable
final class SolarAnalysisModel {
    static let seenKeyPrefix = "solarHealthSeenFindings."
    private let api: (any SolarAnalysisAPI)?
    private let store: SolarAnalysisStore
    private let defaults: UserDefaults
    private var scope: SolarForecastSiteScope?
    @ObservationIgnored private var request: Task<Void, Never>?
    @ObservationIgnored private var generation = 0
    @ObservationIgnored var authorizedScope: () -> SolarForecastSiteScope? = { nil }

    private(set) var state: SolarAnalysisState = .pending
    var snapshot: SolarAnalysisSnapshot? { state.snapshot }
    var usesServer: Bool { api != nil }

    init(api: (any SolarAnalysisAPI)?, store: SolarAnalysisStore, defaults: UserDefaults = .standard) {
        self.api = api
        self.store = store
        self.defaults = defaults
    }

    /// Offline display is scoped independently of permission to make network requests.
    func restore(scope: SolarForecastSiteScope?) {
        cancelRefresh()
        self.scope = scope
        guard usesServer, let scope, let snapshot = store.snapshot(for: scope) else {
            state = .pending
            return
        }
        state = .ready(snapshot)
    }

    func cancelRefresh() {
        generation += 1
        request?.cancel()
        request = nil
    }

    func keepCurrent() async {
        guard usesServer, let scope else { return }
        while !Task.isCancelled, self.scope == scope {
            await refresh()
            do { try await Task.sleep(for: .seconds(60)) } catch { return }
        }
    }

    func refresh() async {
        guard let api, let scope, authorizedScope() == scope, !Task.isCancelled else { return }
        if let request {
            await request.value
            return
        }
        let generation = generation
        let task = Task { [weak self] in
            guard let self else { return }
            await load(api, scope: scope, generation: generation)
        }
        request = task
        await task.value
    }

    private func load(
        _ api: any SolarAnalysisAPI, scope: SolarForecastSiteScope, generation: Int
    ) async {
        defer { if generation == self.generation { request = nil } }
        guard canPublish(scope, generation: generation) else { return }
        do {
            let snapshot = try await api.fetchSolarAnalysis(siteID: scope.siteID)
            guard canPublish(scope, generation: generation) else { return }
            if let snapshot {
                try? store.save(snapshot, for: scope)
                state = .ready(snapshot)
            } else if self.snapshot == nil {
                state = .pending
            }
        } catch {
            guard canPublish(scope, generation: generation) else { return }
            if case PWUsageAPIError.signInRequired = error {
                try? store.remove(for: scope)
                state = .failed
            } else if self.snapshot == nil {
                state = .failed
            }
        }
    }

    private func canPublish(_ scope: SolarForecastSiteScope, generation: Int) -> Bool {
        generation == self.generation && authorizedScope() == scope && !Task.isCancelled
    }

    func savings(forCycle cycle: SavingsCycle?) -> SavingsState {
        if state == .failed { return .notReady(.serverUnavailable) }
        guard let snapshot else { return .notReady(.serverPending) }
        switch snapshot.savingsUnavailable {
        case .repricing: return .notReady(.repricing)
        case .noHistory: return .notReady(.flowsMissing)
        case .noRatePlan: return .notReady(.noTimeline)
        case .noFixedComparisonPlan: return .notReady(.noReferencePlan)
        case nil: break
        }
        guard let result = snapshot.savings else { return .notReady(.serverPending) }
        if let cycle, result.cycleStart != cycle.start || result.cycleEnd != cycle.end {
            return .notReady(.serverPending)
        }
        return .server(result)
    }

    var hasUnreadFinding: Bool {
        access(keyPath: \.hasUnreadFinding)
        guard let key = seenKey, let report = snapshot?.solarHealth?.report else { return false }
        let seen = Set(defaults.stringArray(forKey: key) ?? [])
        return report.visibleFindings.contains { !seen.contains($0.id) }
    }

    func markFindingsSeen() {
        guard let key = seenKey, let report = snapshot?.solarHealth?.report else { return }
        withMutation(keyPath: \.hasUnreadFinding) {
            defaults.set(report.visibleFindings.map(\.id), forKey: key)
        }
    }

    private var seenKey: String? {
        scope.map { Self.seenKeyPrefix + $0.storageHash }
    }
}
