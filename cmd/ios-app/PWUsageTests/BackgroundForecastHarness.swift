import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
struct BackgroundForecastHarness {
    let api = BackgroundForecastAPI()
    let defaults: UserDefaults
    let provider: StubAutomaticProvider
    let records: TestLayoutRecords
    let historyStore: SolarHistoryStore
    let model: PWUsageAppModel

    init(cacheSites: Bool = false, accounts: AccountsAPIGateFake? = nil) async throws {
        guard let savedDefaults = UserDefaults(suiteName: "BackgroundForecastTests.\(UUID().uuidString)") else {
            throw PWUsageAPIError.invalidResponse
        }
        defaults = savedDefaults
        defaults.set("account-a", forKey: PWUsageAppModel.accountScopeDefaultsKey)
        defaults.set("site-a", forKey: PWUsageAppModel.selectedSiteDefaultsKey)
        let tempDir = FileManager.default.temporaryDirectory.appendingPathComponent(
            "bg-\(UUID().uuidString)", isDirectory: true
        )
        let solarSetup = ServerSolarLayoutRecords(
            api: nil, cache: ServerSolarSystemCache(directory: tempDir.appendingPathComponent("ServerSolar")),
            environment: .init(activeAccountScopeID: { "account-a" }, calendar: .current, now: Date.init)
        )
        records = TestLayoutRecords(target: solarSetup)
        historyStore = SolarHistoryStore(directory: tempDir.appendingPathComponent("SolarHistory"))
        let scope = SolarForecastSiteScope(accountScopeID: "account-a", siteID: "site-a")
        let date = Date(timeIntervalSince1970: 1_790_000_000)
        try await records.setLocation(SolarProviderFixture.location, scope: scope, at: date)
        let plane = DetectedSolarLayout.Plane(
            azimuth: 180, tilt: 30, dcKwp: 5, effectiveKw: 4.25,
            azimuthRange90: [175, 185], tiltRange90: [25, 35]
        )
        let result = DetectedSolarLayout(
            status: .detected, confidence: "high", reasons: [],
            planes: [plane], acClipKw: nil,
            historyDays: 365, clearDays: 100, firstDay: "2025-01-01", lastDay: "2026-01-01"
        )
        try await records.saveResult(result, scope: scope, for: SolarProviderFixture.location, at: date)
        let clock = api.clock
        provider = StubAutomaticProvider(now: { clock.now() })
        let service = SolarForecastService(
            providers: [provider],
            policy: SolarForecastSelectionPolicy(automaticProviderID: .openMeteo),
            history: SolarForecastHistory(file: InMemorySolarFile(), clock: clock), clock: clock
        )
        model = PWUsageAppModel(
            configuration: try AppConfiguration(apiOriginString: "https://pwusage.test", allowUnlistedHost: true),
            api: api, now: { clock.now() }, userDefaults: defaults, forecastService: service,
            siteStore: cacheSites ? SiteStore(fileURL: tempDir.appendingPathComponent("sites.json")) : nil,
            accountsAPI: accounts, solarHistory: historyStore, solarSetup: solarSetup
        )
    }
}

@MainActor
final class BackgroundForecastAPI: PWUsageApplicationAPI {
    let clock = MutableSolarClock(Date(timeIntervalSince1970: 1_800_000_000))
    var sites = [MobileSite(id: "site-a", name: "Home", utility: "Test")]
    private(set) var siteFetches = 0
    var holdPlanningContext = false
    private(set) var planningContextFetches = 0
    private var planningContinuations: [CheckedContinuation<Void, Never>] = []

    var holdNextSites = false
    var heldSites: CheckedContinuation<Void, Never>?
    var sitesError: (any Error)?

    func fetchSites() async throws -> [MobileSite] {
        siteFetches += 1
        if let sitesError { throw sitesError }
        let snapshot = sites
        if holdNextSites {
            holdNextSites = false
            await withCheckedContinuation { heldSites = $0 }
            heldSites = nil
        }
        return snapshot
    }
    func fetchBill(siteID: String) async throws -> MobileBillResponse { throw PWUsageAPIError.invalidResponse }
    func fetchLoadPlanningContext(siteID: String) async throws -> MobileLoadPlanningContextResponse {
        planningContextFetches += 1
        if holdPlanningContext { await withCheckedContinuation { planningContinuations.append($0) } }
        return MobileLoadPlanningContextResponse(
            version: 1, site: .init(id: siteID, timezone: "UTC"),
            units: .init(power: "kW", localMinute: "minute-of-day"),
            asOf: clock.now(), availability: .available, unavailableReason: nil, usableDayCount: 14,
            historyStart: clock.now().addingTimeInterval(-14 * 86400),
            historyEnd: clock.now().addingTimeInterval(-60),
            slots: (0 ..< 48).map {
                .init(localMinute: $0 * 30, homeKw: 1, batteryNetChargeKw: 0, sampleCount: 14, coverage: 1)
            }
        )
    }

    func resumePlanningContext() {
        holdPlanningContext = false
        let pending = planningContinuations
        planningContinuations.removeAll()
        pending.forEach { $0.resume() }
    }

    var solarHistoryResponse = SiteDaysResponse(timeZone: .gmt, days: [], nextFrom: nil)

    func fetchSiteDays(
        siteID: String, from: String, changedSince: Date?
    ) async throws -> SiteDaysResponse {
        solarHistoryResponse
    }

    func exchangeSession(_ exchange: MobileSessionExchange) async throws -> MobileSessionCredential {
        throw PWUsageAPIError.invalidResponse
    }
    func store(_ credential: MobileSessionCredential) {}
    func logout(credential: MobileSessionCredential?) async throws {}
    func takeSiteAuthCookie() -> MobileSessionCredential? {
        clearSiteAuthCookie()
        return nil
    }

    func clearSiteAuthCookie() {}
}
