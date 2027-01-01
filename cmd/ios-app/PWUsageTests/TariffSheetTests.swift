import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@Suite("Tariff sheet")
struct TariffSheetTests {
    @Test("Tesla sync requires fresh command access")
    @MainActor
    func rejectsOfflineSync() async {
        let coordinator = DashboardCoordinator(siteID: "site-1", api: TariffTestAPI(), timerInterval: nil)
        var checked = false
        coordinator.verifyCommandAccess = { _ in
            checked = true
            throw URLError(.notConnectedToInternet)
        }
        _ = try? await coordinator.commitTeslaSync(fingerprint: "reviewed")
        #expect(checked)
    }

    static let fixture = TariffTimelineFixture.json
}

@MainActor
@Suite("Tariff authorization")
struct TariffAuthorizationTests {
    @Test("A home or connection change during verification prevents the command", arguments: [true, false])
    func changedDuringVerification(switchHome: Bool) async {
        let api = TariffTestAPI()
        let dashboard = DashboardCoordinator(siteID: "a", api: api, timerInterval: nil)
        dashboard.verifyCommandAccess = { [weak dashboard] _ in
            if switchHome { dashboard?.selectSite("b") } else { dashboard?.requiresTeslaReconnect = true }
        }
        await #expect(throws: CancellationError.self) {
            try await dashboard.commitTeslaSync(fingerprint: "reviewed")
        }
        #expect(api.commits.isEmpty)
    }

    @Test("Preview is read-only and a failed commit is sent exactly once with the reviewed fingerprint")
    func reviewedSync() async {
        let api = TariffTestAPI()
        let dashboard = DashboardCoordinator(siteID: "a", api: api, timerInterval: nil)
        var verified: [String] = []
        dashboard.verifyCommandAccess = { verified.append($0) }
        _ = try? await dashboard.previewTeslaSync()
        #expect(api.previews == ["a"])
        #expect(verified.isEmpty)
        #expect(api.commits.isEmpty)
        await #expect(throws: PWUsageAPIError.invalidResponse) {
            try await dashboard.commitTeslaSync(fingerprint: "reviewed")
        }
        #expect(verified == ["a"])
        #expect(api.commits == ["a/reviewed"])
    }

    @Test func requiresVerifiedSession() async throws {
        let api = TariffTestAPI()
        let coordinator = DashboardCoordinator(siteID: "a", api: api, timerInterval: nil)
        coordinator.restoreLaunchCache(nil, sessionVerified: false)
        await #expect(throws: PWUsageAPIError.signInRequired) { try await coordinator.fetchTariffTimeline() }
        #expect(api.calls == 0)
        coordinator.authenticationRestored()
        _ = try await coordinator.fetchTariffTimeline()
        #expect(api.calls == 1)
        coordinator.authenticationInvalidated()
        await #expect(throws: PWUsageAPIError.signInRequired) { try await coordinator.fetchTariffTimeline() }
        #expect(api.calls == 1)
    }

    @Test func discardsResponseAfterSiteSwitch() async throws {
        let api = TariffTestAPI()
        let coordinator = DashboardCoordinator(siteID: "a", api: api, timerInterval: nil)
        coordinator.authenticationRestored()
        api.beforeReturn = { coordinator.selectSite("b") }
        await #expect(throws: CancellationError.self) { try await coordinator.fetchTariffTimeline() }
    }

    @Test func unauthorizedResponseInvalidatesSession() async throws {
        let api = TariffTestAPI()
        let coordinator = DashboardCoordinator(siteID: "a", api: api, timerInterval: nil)
        coordinator.authenticationRestored()
        api.error = .signInRequired
        await #expect(throws: PWUsageAPIError.signInRequired) { try await coordinator.fetchTariffTimeline() }
        #expect(coordinator.requiresSignIn)
    }
}

@MainActor
private final class TariffTestAPI: MobileDashboardDataAPI, MobileTeslaSyncAPI {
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
            from: Data(TariffSheetTests.fixture.utf8)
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

    func fetchLivePower(siteID: String) async throws -> MobileLivePowerResponse {
        throw PWUsageAPIError.invalidResponse
    }

    func refreshToday(
        siteID: String,
        request: SiteTodayRefreshRequest
    ) async throws -> SiteTodayRefreshResponse {
        throw PWUsageAPIError.invalidResponse
    }

    func fetchBill(siteID: String) async throws -> MobileBillResponse { throw PWUsageAPIError.invalidResponse }
}
