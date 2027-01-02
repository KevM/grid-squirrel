import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

struct SmartShiftJobIntegrationTests {
    @Test("Smart Shift opens on the Job this phone picked, and never on the server's flag")
    @MainActor
    func defaultJobIsThisPhonesPick() throws {
        let suiteName = "LoadTimingViewTests.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suiteName))
        defaults.removePersistentDomain(forName: suiteName)
        func store() -> LoadProfileStore {
            LoadProfileStore(siteID: "s1", transport: DemoAPI(), cache: SiteJobsCache(userDefaults: defaults),
                             picks: JobPickStore(userDefaults: defaults))
        }
        SiteJobsCache(userDefaults: defaults).save(DemoAPI.starterJobs(), siteID: "s1", at: Date())
        #expect(SmartShiftJobMenu.shownJobID(store: store()) == "car")
        try store().selectProfile(id: "dryer")
        #expect(SmartShiftJobMenu.shownJobID(store: store()) == "dryer")
    }

    @Test("When the picked job is deleted elsewhere the page moves to the first job, never blank")
    @MainActor
    func shownJobFallsBackWhenPickIsDeleted() async throws {
        let suiteName = "LoadTimingViewTests.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suiteName))
        defaults.removePersistentDomain(forName: suiteName)
        let api = DemoAPI()
        let store = LoadProfileStore(siteID: "s1", transport: api, cache: SiteJobsCache(userDefaults: defaults),
                                     picks: JobPickStore(userDefaults: defaults))
        await store.refresh()
        try store.selectProfile(id: "washer")
        #expect(SmartShiftJobMenu.shownJobID(store: store) == "washer")
        _ = try await api.send(.delete(id: "washer"), siteID: "s1")
        await store.refresh()
        #expect(SmartShiftJobMenu.shownJobID(store: store) == "car")
    }
}
