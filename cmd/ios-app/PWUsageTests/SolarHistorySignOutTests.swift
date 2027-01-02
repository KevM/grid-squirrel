import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

struct SolarHistorySignOutTests: HistoryTestData {
    @Test("Sign out prevents an in-flight sync from restoring removed history")
    @MainActor
    func signOutInvalidatesInFlightSync() async throws {
        let now = date("2026-10-31T12:00:00Z")
        let folder = temporaryFolder()
        let store = SolarHistoryStore(directory: folder)
        let api = SuspendedHistoryAPI()
        let scope = SolarForecastSiteScope(accountScopeID: "a", siteID: "in-flight")
        let day = historyDay(day: "2026-10-31", start: date("2026-10-31T00:00:00Z"),
                             fetchedAt: now, slots: Array(repeating: 1, count: 288))
        _ = try await store.sync(scope: scope, api: HistoryAPI(responses: initialResponses(
            SiteDaysResponse(timeZone: zone("UTC"), days: [day], nextFrom: nil))), now: now)
        #expect(FileManager.default.fileExists(atPath: folder.path))
        let sync = Task { try await store.sync(scope: scope, api: api, now: now) }
        await api.waitUntilRequested()
        let cleanup = SolarSessionCleanup(historyStore: store)
        let configuration = try AppConfiguration(apiOriginString: "https://pwusage.test", allowUnlistedHost: true)
        let auth = MobileAuthService(configuration: configuration, forecastCleanup: cleanup)
        try await auth.invalidateAuthenticatedSession()
        await api.resume(with: SiteDaysResponse(timeZone: zone("UTC"), days: [], nextFrom: nil))
        await #expect(throws: CancellationError.self) { try await sync.value }
        #expect(!FileManager.default.fileExists(atPath: folder.path))
    }
}
