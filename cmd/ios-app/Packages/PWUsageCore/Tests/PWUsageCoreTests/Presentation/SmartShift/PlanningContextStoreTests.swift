import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

@MainActor
struct PlanningContextStoreTests {
    @Test("Each home has its own profile and clock rollback invalidates the cache")
    func perHomeCache() async {
        let api = ProfileAPI()
        let store = PlanningContextStore(api: api, now: { api.now })
        for home in ["a", "b", "a", "b"] {
            let outcome = await store.load(siteID: home)
            #expect(outcome.context != nil)
            #expect(outcome.unavailableReason == nil)
        }
        #expect(api.contextSiteIDs == ["a", "b"])
        api.now.addTimeInterval(-60)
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

    @Test("Context errors map distinctly to unavailable reasons")
    func contextErrorsMapDistinctly() async {
        func reason(
            error: Error? = nil, unavailable: Bool = false, reasonText: String? = nil
        ) async -> SolarForecastUnavailableReason? {
            let api = ProfileAPI()
            api.contextError = error
            api.contextIsUnavailable = unavailable
            api.contextUnavailableReason = reasonText
            let store = PlanningContextStore(api: api, now: { api.now })
            return await store.load(siteID: "site-a").unavailableReason
        }

        #expect(await reason(error: PWUsageAPIError.recoverableServerError(statusCode: 500)) == .requestFailed)
        #expect(await reason(error: MobileLoadPlanningContextResponse.ContractError.invalidSource) == .contextMalformed)
        #expect(await reason(error: MobileLoadPlanningContextResponse.ContractError.timestampSkew) == .contextInvalid)
        #expect(await reason(error: PWUsageAPIError.requestRejected(statusCode: 404, message: nil)) == .serverOutdated)
        #expect(await reason(unavailable: true, reasonText: "timestamp-misaligned") == .timestampMisaligned)
        #expect(await reason(unavailable: true, reasonText: "insufficient-history") == .insufficientHistory)
        #expect(await reason(unavailable: true) == .contextUnavailable)
    }

    @Test("A failed access check preserves verified profiles until sign-out")
    func accessLoss() async {
        let api = ProfileAPI()
        let store = PlanningContextStore(api: api, now: { api.now })
        _ = await store.load(siteID: "a")
        store.cancelRequests()
        #expect(await store.load(siteID: "a").context != nil)
        store.reset()
        _ = await store.load(siteID: "a")
        #expect(api.contextSiteIDs == ["a", "a"])
    }

    @Test("The cache expires at the 24-hour boundary")
    func expiry() async {
        let api = ProfileAPI()
        let store = PlanningContextStore(api: api, now: { api.now })
        _ = await store.load(siteID: "a")
        api.now.addTimeInterval(86399)
        _ = await store.load(siteID: "a")
        #expect(api.contextSiteIDs.count == 1)
        api.now.addTimeInterval(1)
        _ = await store.load(siteID: "a")
        #expect(api.contextSiteIDs.count == 2)
    }
}

@MainActor
private final class ProfileAPI: MobileLoadPlanningDataAPI {
    var now = Date(timeIntervalSince1970: 1_800_000_000)
    var contextSiteIDs: [String] = []
    var contextError: Error?
    var contextIsUnavailable = false
    var contextUnavailableReason: String?

    func fetchLoadPlanningContext(siteID: String) async throws -> MobileLoadPlanningContextResponse {
        contextSiteIDs.append(siteID)
        if let contextError { throw contextError }
        return .fixture(siteID: siteID, asOf: now, usableDayCount: contextIsUnavailable ? 2 : 14,
                        availability: contextIsUnavailable ? .unavailable : .available,
                        unavailableReason: contextUnavailableReason)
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
