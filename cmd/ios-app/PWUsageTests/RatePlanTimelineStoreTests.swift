import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
@Suite("Rate plan timeline store")
struct RatePlanTimelineStoreTests {
    private let scopeA = SolarForecastSiteScope(accountScopeID: "account-1", siteID: "a")
    private let scopeB = SolarForecastSiteScope(accountScopeID: "account-1", siteID: "b")

    @Test("Editing preserves the receipt, retires the validator and compares pricing inputs",
          arguments: ["USD", "CAD"])
    func editReceipt(currency: String) async throws {
        struct Receipt {
            let timeline: SiteTariffsTimelineResponse
            let revision: Int
        }
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = RatePlanTimelineStore(directory: folder)
        try await store.save(decodeFixture(siteID: "a"), etag: "old", scope: scopeA)
        let repository = TariffTimelineRepository(store: store)
        let api = RevalidatingTariffTestAPI(nextFetch: .unchanged)
        let session = TariffSession(siteID: "a", scope: scopeA, api: api) { true }
        let updated = try decodeFixture(siteID: "a", currency: currency)
        let edit = try await repository.edit(session, siteStore: nil, timeline: \Receipt.timeline) { _, _ in
            Receipt(timeline: updated, revision: 7)
        }
        #expect(edit.receipt.revision == 7)
        #expect(edit.entry.timeline == updated)
        #expect(edit.entry.etag == nil)
        #expect(edit.changesPricing == (currency != "USD"))
    }

    @Test("An edit response from a different home cannot reach publication")
    func foreignEdit() async throws {
        let api = RevalidatingTariffTestAPI(nextFetch: .unchanged)
        let session = TariffSession(siteID: "a", scope: nil, api: api) { true }
        let repository = TariffTimelineRepository(store: .shared)
        let foreign = try decodeFixture(siteID: "b")
        await #expect(throws: PWUsageAPIError.invalidResponse) {
            try await repository.edit(session, siteStore: nil, timeline: \SiteTariffsTimelineResponse.self) { _, _ in
                foreign
            }
        }
    }

    @Test("Revalidating with 304 keeps the saved copy intact")
    func unchangedKeepsSavedCopy() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = RatePlanTimelineStore(directory: folder)
        let initial = try decodeFixture(siteID: "a")
        try await store.save(initial, etag: "\"etag-v1\"", scope: scopeA)

        let api = RevalidatingTariffTestAPI(nextFetch: .unchanged)
        let coordinator = DashboardCoordinator(
            siteID: "a",
            api: api,
            accountScopeID: "account-1",
            timerInterval: nil,
            ratePlanTimelines: store
        )
        coordinator.authenticationRestored()

        let result = try await coordinator.revalidateTariffTimeline()
        #expect(result == initial)
        #expect(api.lastKnownETag == "\"etag-v1\"")
        let saved = try #require(await store.saved(scope: scopeA))
        #expect(saved.timeline == initial)
        #expect(saved.etag == "\"etag-v1\"")
    }

    @Test("Refreshing a server bill revalidates the saved Savings timeline")
    func serverBillRefreshRevalidatesTimeline() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = RatePlanTimelineStore(directory: folder)
        let initial = try decodeFixture(siteID: "a")
        let updated = try decodeFixture(siteID: "a", currency: "CAD")
        try await store.save(initial, etag: "old", scope: scopeA)
        let api = RevalidatingTariffTestAPI(nextFetch: .changed(updated, etag: "new"))
        let coordinator = DashboardCoordinator(
            siteID: "a", api: api, accountScopeID: "account-1", timerInterval: nil, ratePlanTimelines: store
        )
        await coordinator.refreshBill(trigger: .userGesture)
        #expect(api.lastKnownETag == "old")
        #expect(coordinator.savingsTimeline == updated)
    }

    @Test("Editor responses replace the saved copy immediately")
    func editorResponseReplacesSavedCopy() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = RatePlanTimelineStore(directory: folder)
        let initial = try decodeFixture(siteID: "a", currency: "USD")
        try await store.save(initial, etag: "\"etag-v1\"", scope: scopeA)

        let updated = try decodeFixture(siteID: "a", currency: "CAD")
        let api = RevalidatingTariffTestAPI(
            nextFetch: .changed(updated, etag: "\"etag-v2\""),
            mutationResponse: updated
        )
        let coordinator = DashboardCoordinator(
            siteID: "a",
            api: api,
            accountScopeID: "account-1",
            timerInterval: nil,
            ratePlanTimelines: store
        )
        coordinator.authenticationRestored()

        let fetched = try await coordinator.fetchTariffTimeline()
        #expect(fetched == updated)
        let afterFetch = try #require(await store.saved(scope: scopeA))
        #expect(afterFetch.timeline == updated)
        #expect(afterFetch.etag == "\"etag-v2\"")

        let edited = try decodeFixture(siteID: "a", currency: "GBP")
        await coordinator.refreshBill(trigger: .userGesture)
        api.nextFetch = .unchanged
        api.mutationResponse = edited
        let created = try await coordinator.createTariffPeriod(sampleWriteRequest())
        #expect(created == edited)
        #expect(api.billFetchCount == 2)
        let afterCreate = try #require(await store.saved(scope: scopeA))
        #expect(afterCreate.timeline == edited)
    }

    @Test("A delayed timeline read cannot replace a newer editor response")
    func editWinsOverPendingRead() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = RatePlanTimelineStore(directory: folder)
        let previous = try decodeFixture(siteID: "a")
        let edited = try decodeFixture(siteID: "a", currency: "CAD")
        let api = RevalidatingTariffTestAPI(nextFetch: .changed(previous, etag: "old"), mutationResponse: edited)
        let coordinator = DashboardCoordinator(
            siteID: "a", api: api, accountScopeID: "account-1", timerInterval: nil, ratePlanTimelines: store
        )
        api.holdFetch = true
        let reading = Task { try await coordinator.revalidateTariffTimeline() }
        try await eventually { api.pending != nil }
        _ = try await coordinator.createTariffPeriod(sampleWriteRequest())
        api.pending?.resume()
        let result = try await reading.value
        #expect(result?.currency == "CAD")
        #expect(coordinator.tariffs.response?.currency == "CAD")
        #expect(coordinator.savingsTimeline?.currency == "CAD")
        let saved = try #require(await store.saved(scope: scopeA))
        #expect(saved.timeline.currency == "CAD")
        #expect(saved.etag == nil)
    }

    @Test("A delayed 304 cannot roll back a newer timeline")
    func delayedNotModified() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = RatePlanTimelineStore(directory: folder)
        try await store.save(try decodeFixture(siteID: "a"), etag: "old", scope: scopeA)
        let api = RevalidatingTariffTestAPI(nextFetch: .unchanged)
        let coordinator = DashboardCoordinator(
            siteID: "a", api: api, accountScopeID: "account-1", timerInterval: nil, ratePlanTimelines: store
        )
        api.holdFetch = true
        let earlier = Task { try await coordinator.revalidateTariffTimeline() }
        try await eventually { api.pending != nil }
        api.holdFetch = false
        let newer = try decodeFixture(siteID: "a", currency: "CAD")
        api.nextFetch = .changed(newer, etag: "new")
        _ = try await coordinator.fetchTariffTimeline()
        api.pending?.resume()
        let result = try await earlier.value
        #expect(result == newer)
        #expect(coordinator.tariffs.response == newer)
        #expect(try await store.saved(scope: scopeA)?.etag == "new")
    }

    @Test("Revalidation never borrows a widget ETag for a saved edit without one")
    func validatorBelongsToItsTimeline() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = RatePlanTimelineStore(directory: folder)
        let edited = try decodeFixture(siteID: "a", currency: "CAD")
        try await store.save(edited, etag: nil, scope: scopeA)
        let sites = SiteStore(fileURL: folder.appendingPathComponent("sites.json"))
        sites.storeSites([MobileSite(id: "a", name: "Home", utility: "Utility")])
        sites.storeTariffs(try decodeFixture(siteID: "a"), etag: "old", for: "a", at: .now)
        let api = RevalidatingTariffTestAPI(nextFetch: .changed(edited, etag: "new"))
        let coordinator = DashboardCoordinator(
            siteID: "a", api: api, accountScopeID: "account-1", timerInterval: nil,
            siteStore: sites, ratePlanTimelines: store
        )
        _ = try await coordinator.revalidateTariffTimeline()
        #expect(api.lastKnownETag == nil)
        #expect(sites.tariffs(siteID: "a")?.etag == "new")
        #expect(sites.tariffs(siteID: "a")?.timeline.currency == "CAD")
    }

    @Test("A conditional request for one home cannot publish after switching away and back")
    func staleSession() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = RatePlanTimelineStore(directory: folder)
        let api = RevalidatingTariffTestAPI(nextFetch: .changed(try decodeFixture(siteID: "a"), etag: "old"))
        let coordinator = DashboardCoordinator(
            siteID: "a", api: api, accountScopeID: "account-1", timerInterval: nil, ratePlanTimelines: store
        )
        api.holdFetch = true
        let reading = Task { try await coordinator.revalidateTariffTimeline() }
        try await eventually { api.pending != nil }
        coordinator.selectSite("b")
        coordinator.selectSite("a")
        api.pending?.resume()
        await #expect(throws: CancellationError.self) { try await reading.value }
        #expect(coordinator.tariffs.response == nil)
        #expect(try await store.saved(scope: scopeA) == nil)
    }

    @Test("Sign-out removes saved rate plan timelines")
    func signOutRemovesSavedTimelines() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let timelines = RatePlanTimelineStore(directory: folder.appendingPathComponent("timelines"))
        try await timelines.save(try decodeFixture(siteID: "a"), etag: "\"etag-a\"", scope: scopeA)
        try await timelines.save(try decodeFixture(siteID: "b"), etag: "\"etag-b\"", scope: scopeB)

        let cleanup = SolarSessionCleanup(
            historyStore: SolarHistoryStore(directory: folder.appendingPathComponent("history")),
            ratePlanTimelineStore: timelines
        )

        try await cleanup.signOut()

        let reloaded = RatePlanTimelineStore(directory: folder.appendingPathComponent("timelines"))
        #expect(try await reloaded.saved(scope: scopeA) == nil)
        #expect(try await reloaded.saved(scope: scopeB) == nil)
    }

    private func decodeFixture(siteID: String, currency: String = "USD") throws -> SiteTariffsTimelineResponse {
        let raw = TariffSheetTests.fixture
            .replacingOccurrences(of: "\"siteId\":\"a\"", with: "\"siteId\":\"\(siteID)\"")
            .replacingOccurrences(of: "\"currency\":\"USD\"", with: "\"currency\":\"\(currency)\"")
        return try MobileContractDecoder.make().decode(
            SiteTariffsTimelineResponse.self,
            from: Data(raw.utf8)
        )
    }

    private func sampleWriteRequest() -> TariffPlanWriteRequest {
        let period = TimePeriodWindowInput(
            touName: .offPeak,
            fromHour: 0,
            fromMinute: 0,
            toHour: 24,
            toMinute: 0,
            buyRate: 0.1,
            sellRate: 0.03
        )
        return TariffPlanWriteRequest(
            name: "Plan",
            effectiveFrom: "2026-01-01",
            effectiveTo: nil,
            seasons: [
                TariffSeasonInput(
                    name: "All Year",
                    fromMonth: 1,
                    toMonth: 12,
                    weekdayPeriods: [period],
                    weekendPeriods: [period]
                )
            ]
        )
    }
}

@MainActor
private final class RevalidatingTariffTestAPI: MobileDashboardDataAPI, MobileTariffDataAPI {
    var nextFetch: TimelineFetch
    var mutationResponse: SiteTariffsTimelineResponse?
    var holdFetch = false
    var pending: CheckedContinuation<Void, Never>?
    var lastKnownETag: String?
    private(set) var billFetchCount = 0

    init(nextFetch: TimelineFetch, mutationResponse: SiteTariffsTimelineResponse? = nil) {
        self.nextFetch = nextFetch
        self.mutationResponse = mutationResponse
    }

    func fetchTariffTimeline(siteID: String) async throws -> SiteTariffsTimelineResponse {
        switch nextFetch {
        case .changed(let timeline, _):
            return timeline
        case .unchanged:
            throw PWUsageAPIError.invalidResponse
        }
    }

    func fetchTariffTimeline(siteID: String, knownETag: String?) async throws -> TimelineFetch {
        lastKnownETag = knownETag
        let result = nextFetch
        if holdFetch { await withCheckedContinuation { pending = $0 } }
        return result
    }

    func refreshTariffsFromTesla(siteID: String) async throws -> SiteTariffsTimelineResponse {
        try requireMutationResponse()
    }

    func createTariffPeriod(
        siteID: String,
        body: TariffPlanWriteRequest
    ) async throws -> SiteTariffsTimelineResponse {
        try requireMutationResponse()
    }

    func updateTariffPeriod(
        siteID: String,
        periodID: Int,
        body: TariffPlanPatchRequest
    ) async throws -> SiteTariffsTimelineResponse {
        try requireMutationResponse()
    }

    func deleteTariffPeriod(siteID: String, periodID: Int) async throws -> SiteTariffsTimelineResponse {
        try requireMutationResponse()
    }

    func retryTariffReattribution(siteID: String) async throws -> SiteTariffsTimelineResponse {
        try requireMutationResponse()
    }

    func fetchLivePower(siteID: String) async throws -> MobileLivePowerResponse {
        throw PWUsageAPIError.invalidResponse
    }

    func refreshToday(
        siteID: String,
        request: SiteTodayRefreshRequest
    ) async throws -> SiteTodayRefreshResponse {
        throw PWUsageAPIError.invalidResponse
    }

    func fetchBill(siteID: String) async throws -> MobileBillResponse {
        billFetchCount += 1
        return MobileBillResponse(
            version: 1, site: .init(id: siteID, name: "Home", timezone: "UTC"),
            currentBill: .init(estimatedCost: 42, currency: "USD", cycleStart: .distantPast,
                               cycleEnd: .distantFuture, periods: []),
            loadTiming: nil, tariffReattribution: nil, sources: .init(calculatedAt: .now, energyDataThrough: nil)
        )
    }

    private func requireMutationResponse() throws -> SiteTariffsTimelineResponse {
        guard let mutationResponse else { throw PWUsageAPIError.invalidResponse }
        return mutationResponse
    }
}
