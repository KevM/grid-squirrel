import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

@MainActor
struct TariffSessionTests {
    private let scopeA = SolarForecastSiteScope(accountScopeID: "account-1", siteID: "a")

    private final class API: MobileTeslaSyncAPI {
        var commits: [String] = []
        var previews: [String] = []

        func previewTeslaSync(siteID: String) async throws -> TeslaSyncPreviewDTO {
            previews.append(siteID)
            throw PWUsageAPIError.invalidResponse
        }

        func commitTeslaSync(siteID: String, fingerprint: String) async throws -> TeslaSyncResultDTO {
            commits.append("\(siteID)/\(fingerprint)")
            throw PWUsageAPIError.invalidResponse
        }

        var calls = 0
        var beforeReturn: (() -> Void)?
        var error: PWUsageAPIError?

        func fetchTariffTimeline(siteID: String) async throws -> SiteTariffsTimelineResponse {
            calls += 1
            if let error { throw error }
            beforeReturn?()
            return try MobileContractDecoder.make().decode(
                SiteTariffsTimelineResponse.self,
                from: Data(TariffTimelineFixture.json.utf8)
            )
        }

        func refreshTariffsFromTesla(siteID: String) async throws -> SiteTariffsTimelineResponse {
            try await fetchTariffTimeline(siteID: siteID)
        }

        func createTariffPeriod(
            siteID: String,
            body: TariffPlanWriteRequest
        ) async throws -> SiteTariffsTimelineResponse {
            try await fetchTariffTimeline(siteID: siteID)
        }

        func updateTariffPeriod(
            siteID: String,
            periodID: Int,
            body: TariffPlanPatchRequest
        ) async throws -> SiteTariffsTimelineResponse {
            try await fetchTariffTimeline(siteID: siteID)
        }

        func deleteTariffPeriod(siteID: String, periodID: Int) async throws -> SiteTariffsTimelineResponse {
            try await fetchTariffTimeline(siteID: siteID)
        }

        func retryTariffReattribution(siteID: String) async throws -> SiteTariffsTimelineResponse {
            try await fetchTariffTimeline(siteID: siteID)
        }
    }

    private func decodeFixture(siteID: String, currency: String = "USD") throws -> SiteTariffsTimelineResponse {
        let raw = TariffTimelineFixture.json
            .replacingOccurrences(of: "\"siteId\":\"a\"", with: "\"siteId\":\"\(siteID)\"")
            .replacingOccurrences(of: "\"currency\":\"USD\"", with: "\"currency\":\"\(currency)\"")
        return try MobileContractDecoder.make().decode(
            SiteTariffsTimelineResponse.self,
            from: Data(raw.utf8)
        )
    }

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
        let api = API()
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
        let api = API()
        let session = TariffSession(siteID: "a", scope: nil, api: api) { true }
        let repository = TariffTimelineRepository(store: .shared)
        let foreign = try decodeFixture(siteID: "b")
        await #expect(throws: PWUsageAPIError.invalidResponse) {
            try await repository.edit(session, siteStore: nil, timeline: \SiteTariffsTimelineResponse.self) { _, _ in
                foreign
            }
        }
    }

    @Test("Tesla sync requires fresh command access")
    func rejectsOfflineSync() async {
        let api = API()
        let session = TariffSession(siteID: "a", scope: scopeA, api: api) { true }
        var checked = false
        await #expect(throws: URLError(.notConnectedToInternet)) {
            try await session.commitTeslaSync(fingerprint: "reviewed", verify: { _ in
                checked = true
                throw URLError(.notConnectedToInternet)
            }, requiresReconnect: { false })
        }
        #expect(checked)
        #expect(api.commits.isEmpty)
    }

    @Test("A home or connection change during verification prevents the command", arguments: [true, false])
    func changedDuringVerification(switchHome: Bool) async {
        let api = API()
        var current = true
        var reconnect = false
        let session = TariffSession(siteID: "a", scope: scopeA, api: api) { current }
        await #expect(throws: CancellationError.self) {
            try await session.commitTeslaSync(fingerprint: "reviewed", verify: { _ in
                if switchHome { current = false } else { reconnect = true }
            }, requiresReconnect: { reconnect })
        }
        #expect(api.commits.isEmpty)
    }

    @Test("Preview is read-only and a failed commit is sent once with the reviewed fingerprint")
    func reviewedSync() async {
        let api = API()
        let session = TariffSession(siteID: "a", scope: scopeA, api: api) { true }
        var verified: [String] = []
        await #expect(throws: PWUsageAPIError.invalidResponse) { try await session.previewTeslaSync() }
        #expect(api.previews == ["a"])
        #expect(api.commits.isEmpty)
        await #expect(throws: PWUsageAPIError.invalidResponse) {
            try await session.commitTeslaSync(fingerprint: "reviewed", verify: { verified.append($0) },
                                              requiresReconnect: { false })
        }
        #expect(verified == ["a"])
        #expect(api.commits == ["a/reviewed"])
    }

    @Test("A read overtaken by an edit cannot restore an old timeline")
    func editDuringRead() async throws {
        let api = API()
        let repository = TariffTimelineRepository(store: .shared)
        let session = TariffSession(siteID: "a", scope: nil, api: api) { true }
        api.beforeReturn = { repository.recordEdit() }
        let result = try await repository.fetch(session, conditional: false, siteStore: nil)
        guard case .superseded = result else {
            Issue.record("The old timeline was published")
            return
        }
        #expect(api.calls == 1)
    }

    @Test("A revoked session cannot deliver a completed rate request")
    func accessLostDuringRead() async {
        var current = true
        let api = API()
        let session = TariffSession(siteID: "a", scope: nil, api: api) { current }
        api.beforeReturn = { current = false }
        await #expect(throws: CancellationError.self) {
            try await session.query { try await $0.fetchTariffTimeline(siteID: $1) }
        }
    }
}
