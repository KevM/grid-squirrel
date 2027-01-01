import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
struct PlanningContextStoreTests {
    @Test("Each home has its own profile and clock rollback invalidates the cache")
    func perHomeCache() async {
        let api = DashboardAPISpy()
        let store = PlanningContextStore(api: api, now: { api.contextAsOf })
        for home in ["a", "b", "a", "b"] {
            let outcome = await store.load(siteID: home)
            #expect(outcome.context != nil)
            #expect(outcome.unavailableReason == nil)
        }
        #expect(api.contextSiteIDs == ["a", "b"])
        api.contextAsOf.addTimeInterval(-60)
        _ = await store.load(siteID: "a")
        #expect(api.contextSiteIDs == ["a", "b", "a"])
    }

    @Test("A cancelled fetch cannot overwrite the replacement profile for the same home")
    func oldRequestFinishesLast() async throws {
        let api = DelayedProfileAPI()
        let store = PlanningContextStore(api: api, now: { api.now })
        let old = Task { await store.load(siteID: "a") }
        try await eventually { api.firstResponse != nil }
        store.reset()
        let fresh = Task { await store.load(siteID: "a") }
        try await eventually { api.requests == 2 }
        let replacement = await fresh.value
        #expect(replacement.context?.asOf == api.now)
        api.firstResponse?.resume()
        let discarded = await old.value
        #expect(discarded.context == nil)
        let cached = await store.load(siteID: "a")
        #expect(cached.context == replacement.context)
        #expect(api.requests == 2)
    }

    @Test("Cancelling a screen does not cancel a shared household request")
    func cancelledWaiter() async throws {
        let api = DelayedProfileAPI()
        let store = PlanningContextStore(api: api, now: { api.now })
        let first = Task { await store.load(siteID: "a") }
        try await eventually { api.firstResponse != nil }
        first.cancel()
        let second = Task { await store.load(siteID: "a") }
        try await staysTrue { api.requests == 1 }
        api.firstResponse?.resume()
        _ = await first.value
        let result = await second.value
        #expect(result.context != nil)
        #expect(api.requests == 1)
    }
}

@MainActor
private final class DelayedProfileAPI: MobileLoadPlanningDataAPI {
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    private(set) var requests = 0
    private(set) var firstResponse: CheckedContinuation<Void, Never>?

    func fetchLoadPlanningContext(siteID: String) async throws -> MobileLoadPlanningContextResponse {
        requests += 1
        if requests == 1 {
            await withCheckedContinuation { firstResponse = $0 }
            return .fixture(siteID: siteID, asOf: now.addingTimeInterval(-60))
        }
        return .fixture(siteID: siteID, asOf: now)
    }
}
