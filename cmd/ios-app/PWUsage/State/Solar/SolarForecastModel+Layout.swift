import Foundation
import PWUsageCore

/// The automatic layout status: cached per account and site, and updated when the server's setup changes.
enum SolarForecastSurface: Hashable { case smartShift, bill, settings }

extension SolarForecastModel {
    /// The selected site's status, read from the server's setup (refreshed at most every five
    /// minutes, or at once after an invalidation) and returned immediately.
    func lookupLayout(siteID: String, operation: Int) async -> MobileSolarLayoutResponse? {
        guard isCurrent(operation), siteID == self.scope?.siteID else { return nil }
        lookupGeneration = operation
        defer { if lookupGeneration == operation { lookupGeneration = nil } }
        guard let scope, let historySync else {
            publishLayoutStatus(.disabled)
            return .disabled
        }
        let bypassTTL = layoutInvalidated
        layoutInvalidated = false
        let eligibility = await cachedEligibility(scope: scope, bypassTTL: bypassTTL)
        guard isCurrent(operation), siteID == self.scope?.siteID else { return nil }
        adoptPersistedEligibility(eligibility)
        if eligibility.isConfirmedDisabled {
            historyEnabled = false
            publishLayoutStatus(.disabled)
            return .disabled
        }
        _ = try? await solarSetup?.refresh(scope: scope, maxAge: bypassTTL ? 0 : 300)
        let record = try? await records.record(scope: scope)
        guard isCurrent(operation), siteID == self.scope?.siteID else { return nil }
        let response = await resolveLayout(scope: scope, record: record, eligibility: eligibility,
                                           historySync: historySync, operation: operation)
        guard isCurrent(operation), let response else { return nil }
        publishLayoutStatus(response)
        return response
    }

    private func resolveLayout(
        scope: SolarForecastSiteScope, record: SolarLayoutRecord?, eligibility: CachedEligibility,
        historySync: SolarHistorySync, operation: Int
    ) async -> MobileSolarLayoutResponse? {
        var currentRecord = record
        if eligibility.needsSync(record: record) {
            let result = await historySync.sync(scope: scope)
            guard isCurrent(operation) else { return nil }
            switch result {
            case .disabled:
                historyEnabled = false
                return .disabled
            case .synced:
                historyEnabled = true
            case nil:
                if eligibility.isEnabled == false || !historyEnabled {
                    historyEnabled = false
                    return .disabled
                }
            }
            // Setup can change while the history request is suspended.
            currentRecord = try? await records.record(scope: scope)
            if result == nil, currentRecord == nil { return nil }
        }
        return currentRecord?.response(historyEnabled: historyEnabled)
            ?? .enabled(location: nil, layout: nil, reason: .needsLocation)
    }

    private struct CachedEligibility {
        let isSyncedWithinTTL: Bool
        let isEnabled: Bool?
        let isConfirmedDisabled: Bool

        func needsSync(record: SolarLayoutRecord?) -> Bool {
            // A saved denial may have come from the retired beta gate, so always recheck it.
            isEnabled == false || (!isSyncedWithinTTL && record == nil)
        }
    }

    /// Every successful history sync, in the foreground or a background refresh, persists
    /// eligibility, so a persisted value is never older than `historyEnabled`; it wins
    /// whenever one exists and the in-memory flag is only its cache.
    private func adoptPersistedEligibility(_ eligibility: CachedEligibility) {
        if let isEnabled = eligibility.isEnabled { historyEnabled = isEnabled }
    }

    private func cachedEligibility(scope: SolarForecastSiteScope, bypassTTL: Bool) async -> CachedEligibility {
        let isEnabled = try? await history.isEnabled(scope: scope)
        let isSynced = (try? await history.isSynced(scope: scope, within: 86_400, now: now())) == true
        let withinTTL = !bypassTTL && isSynced
        let isConfirmed = withinTTL && isEnabled == nil && !historyEnabled
        return CachedEligibility(isSyncedWithinTTL: withinTTL, isEnabled: isEnabled, isConfirmedDisabled: isConfirmed)
    }

    /// Forces the next lookup to ask the server, as pull-to-refresh, settings and a location
    /// post do.
    func invalidateLayout() {
        layoutInvalidated = true
    }

    func appeared(_ surface: SolarForecastSurface) {
        visibleSolarSurfaces.insert(surface)
    }

    func disappeared(_ surface: SolarForecastSurface = .smartShift) {
        visibleSolarSurfaces.remove(surface)
    }

    func historyDisabled() -> Bool {
        let needsReload = lookupGeneration == nil && layoutStatus != nil && layoutStatus != .disabled
        historyEnabled = false
        publishLayoutStatus(.disabled)
        return needsReload
    }

    private func publishLayoutStatus(_ response: MobileSolarLayoutResponse) {
        if let previous = layoutStatus, previous != response {
            clearAutomaticPublication()
        }
        layoutStatus = response
    }
}
