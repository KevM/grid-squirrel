import Foundation
import PWUsageCore

extension BatteryHoldActivityCoordinator {
    func reconcile() async {
        // A request that arrives mid-run (new sites, say) runs again rather than being dropped.
        reconcileRequested = true
        guard !isReconciling else { return }
        isReconciling = true
        defer { isReconciling = false }
        while reconcileRequested, sessionActive {
            reconcileRequested = false
            await reconcileOnce()
        }
    }

    func reconcileOnce() async {
        let generation = generation
        let running = host.activities()
        for handle in running {
            await reconcile(handle)
            guard generation == self.generation else { return }
        }
        let live = Set(tracked.values.map(\.handle.attributes.registrationID))
        for entry in store.entries where !live.contains(entry.registrationID) {
            await unregister(siteID: entry.siteID, registrationID: entry.registrationID)
            guard generation == self.generation else { return }
        }
        // Reads the database-backed status only; never a Tesla request.
        let activeSites = Set(tracked.values.map(\.handle.attributes.siteID))
        let resuming = returns.sitesToResume(authorized: Set(siteNames.keys), member: api.activityAccount, now: now())
        for siteID in activeSites.union(resuming) {
            await refreshSite(siteID)
            guard generation == self.generation else { return }
        }
    }

    private func reconcile(_ handle: any BatteryHoldActivityHandle) async {
        let attributes = handle.attributes
        switch handle.lifecycle.reconciliation(authorized: siteNames[attributes.siteID] != nil) {
        case .remove:
            _ = untrack(handle.id)
            await handle.end(nil, immediately: true)
            await unregister(attributes)
        case .wait:
            return
        case .observe:
            track(handle)
            // Retries a registration that gave up, or a token rotated while suspended.
            if let token = handle.pushToken { tokenReceived(token, activityID: handle.id) }
        case .retire:
            _ = untrack(handle.id)
            if store.entry(attributes.registrationID) != nil { await unregister(attributes) }
        }
    }

    func resumeIfNeeded(_ response: BatteryHoldResponse, siteID: String) {
        guard sessionActive, siteNames[siteID] != nil,
              let zone = returns.consume(response, siteID: siteID, member: api.activityAccount, now: now()),
              let hold = response.hold else { return }
        start(hold, siteID: siteID, timeZone: zone)
    }

    func refreshSite(_ siteID: String) async {
        let generation = generation
        let current = activityIDs(siteID: siteID)
        guard let response = try? await api.fetchBatteryHold(siteID: siteID).validating(siteID: siteID),
              generation == self.generation, sessionActive, siteNames[siteID] != nil else { return }
        resumeIfNeeded(response, siteID: siteID)
        await apply(response, siteID: siteID, to: current)
    }

    func activityIDs(siteID: String) -> Set<String> {
        Set(trackedItems(siteID: siteID).map(\.handle.id))
    }
}
