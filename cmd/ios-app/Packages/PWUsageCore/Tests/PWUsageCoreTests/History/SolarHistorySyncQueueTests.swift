import Foundation
import PWUsageCore
@testable import PWUsageHistory
import Testing

extension SolarHistoryStoreTests {
    @Test("A removed home can sync again while a stale network call is suspended", arguments: [false, true])
    func replacementSyncAfterRemoval(all: Bool) async throws {
        let store = SolarHistoryStore(directory: temporaryFolder())
        let scope = SolarForecastSiteScope(accountScopeID: "a", siteID: "home")
        let oldAPI = SuspendedHistoryAPI()
        let old = Task { try await store.sync(scope: scope, api: oldAPI) }
        await oldAPI.waitUntilRequested()
        if all { try await store.removeAll() } else { try await store.remove(scope: scope) }
        let newAPI = SuspendedHistoryAPI()
        let new = Task { try await store.sync(scope: scope, api: newAPI) }
        let page = SiteDaysResponse(timeZone: zone("UTC"), days: [], nextFrom: nil)
        let deadline = ContinuousClock.now.advanced(by: .seconds(5))
        while await !newAPI.hasRequest {
            try #require(ContinuousClock.now < deadline)
            await Task.yield()
        }
        await oldAPI.resume(with: page)
        await #expect(throws: CancellationError.self) { try await old.value }
        let waiting = Task { try await store.sync(scope: scope, api: HistoryAPI(responses: [page])) }
        try await waitForWaiterCount(1, in: store, scope: scope)
        await newAPI.resume(with: page)
        _ = try await new.value
        _ = try await waiting.value
        #expect(await store.waitingSyncCount(scope: scope) == 0)
    }

    @Test("Year-file permissions are bound to both account and home")
    func tokenScope() async throws {
        let store = SolarHistoryStore(directory: temporaryFolder())
        let scope = SolarForecastSiteScope(accountScopeID: "a", siteID: "one")
        let token = await store.generationToken(scope: scope)
        for other in [SolarForecastSiteScope(accountScopeID: "a", siteID: "two"),
                      SolarForecastSiteScope(accountScopeID: "b", siteID: "one")] {
            await #expect(throws: CancellationError.self) { try await store.validateSync(token, for: other) }
            try await store.remove(scope: other)
        }
        try await store.validateSync(token, for: scope)
        try await store.remove(scope: scope)
        await #expect(throws: CancellationError.self) { try await store.validateSync(token, for: scope) }
    }

    @Test("A cancelled page returned by a transport that ignores cancellation cannot advance history")
    func cancelledPage() async throws {
        let store = SolarHistoryStore(directory: temporaryFolder())
        let scope = SolarForecastSiteScope(accountScopeID: "a", siteID: "cancelled")
        let api = SuspendedHistoryAPI()
        let task = Task { try await store.syncFlows(scope: scope, api: api, cycleStartDay: "2026-10-01") }
        await api.waitUntilRequested()
        task.cancel()
        await api.resume(with: SiteDaysResponse(timeZone: zone("UTC"), days: [], nextFrom: nil))
        await #expect(throws: CancellationError.self) { try await task.value }
        #expect(try await store.isEnabled(scope: scope) == nil)
    }
}
