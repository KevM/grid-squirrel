import Foundation
import PWUsageCore

/// Views and prefetch share one store per home, so an in-flight edit survives switching tabs or homes.
@MainActor
final class SiteJobStores {
    private let transport: any SmartShiftJobsTransport
    private let cache: SiteJobsCache
    private let picks: JobPickStore
    private var stores: [String: LoadProfileStore] = [:]

    init(transport: any SmartShiftJobsTransport, defaults: UserDefaults) {
        self.transport = transport
        cache = SiteJobsCache(userDefaults: defaults)
        picks = JobPickStore(userDefaults: defaults)
    }

    func store(for siteID: String) -> LoadProfileStore {
        if let existing = stores[siteID] { return existing }
        let store = LoadProfileStore(siteID: siteID, transport: transport, cache: cache, picks: picks)
        stores[siteID] = store
        return store
    }

    /// A view or a background fetch may still hold the store after it leaves the registry.
    func retainSites(_ siteIDs: Set<String>) {
        for id in stores.keys where !siteIDs.contains(id) {
            stores.removeValue(forKey: id)?.invalidate()
        }
    }

    func invalidateAll() {
        retainSites([])
    }
}
