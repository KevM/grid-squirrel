import Combine
import PWUsageCore
import SwiftUI

@MainActor
final class PWUsageAppModel: ObservableObject {
    enum ScreenState: Equatable {
        case bootstrapping
        case signedOut
        case signedIn
        case noSites
        case unavailable
        /// Accounts are on and the server wants something before the dashboard. Tasks 8-10 own the screens.
        case accountGate(AuthGate)
    }

    @Published var screenState: ScreenState = .bootstrapping
    /// The server's last readable answer from `GET /api/auth/status`; `nil` until one arrives.
    @Published var authStatus: AuthStatus?
    var gate: AuthGate? { authStatus?.gate }
    /// Whether the server's accounts switch is on, as of the last readable status.
    var accountsSignIn: Bool { authStatus?.accountsSignIn ?? false }
    @Published var requiredUpdate: AppUpdateRequirement?
    @Published var sites: [MobileSite] = []
    @Published var selectedSiteID: String?
    @Published var coordinator: DashboardCoordinator? {
        didSet { coordinator?.livePowerVisibilityChanged(selectedTab == .home) }
    }
    @Published var isSigningIn = false
    @Published var isSigningOut = false
    @Published var removedHomesMessage: String?
    @Published var signInMessage: String?
    @Published var isSitePickerPresented = false
    /// Which sites the billing day prompt has already been put off for, this run. See `BillingDayPromptState`.
    @Published var billingDayPrompt = BillingDayPromptState()
    @Published var accountScopeID: String?
    /// The tab on screen. Only `selectTab` persists it; an external Battery Saver
    /// launch moves it for one visit, like the saved site.
    @Published var selectedTab: AppTab {
        didSet { coordinator?.livePowerVisibilityChanged(selectedTab == .home) }
    }
    /// The Settings tab's stack, so the history accessory can open Site History.
    @Published var settingsPath: [SettingsDestination] = []

    /// Builds the dashboard coordinator for a site. Injected so tests can control
    /// the polling cadence and the clock.
    typealias CoordinatorFactory = @MainActor (_ siteID: String, _ accountScopeID: String) -> DashboardCoordinator

    let authService: MobileAuthService
    let api: any PWUsageApplicationAPI
    let accountsAPI: (any AccountsAPI)?
    /// The server origin, for the Settings Account row's web page.
    let apiOrigin: URL
    /// Created on first use by `passkeyService(api:)`.
    var passkeys: PasskeyService?
    let userDefaults: UserDefaults
    let jobsStores: SiteJobStores
    let siteStore: SiteStore?
    /// Replaced on each external route (widget, Battery Saver control) so every
    /// tab rebuilds its stack, dropping old paths and tab-local modals.
    @Published var externalNavigationID: UUID?
    @Published var pendingNavigation: PendingNavigation?
    var pendingBatteryHoldSiteID: String? {
        guard case .batteryHold(let id) = pendingNavigation else { return nil }
        return id
    }
    @Published var batteryHoldNavigationMessage: String?
    let controlSiteStore: BatteryHoldControlSiteStore?
    let liveActivities: BatteryHoldActivityCoordinator?
    /// The throwaway sample-home model behind "Try the demo". See `DemoSession`.
    let isDemo: Bool
    /// The In Demo Mode sheet: the bar opens it, and so does anything that
    /// would leave the sample home (an external launch, an account action).
    @Published var isDemoSheetPresented = false
    @Published var sessionVerified = false
    @Published var networkPath = HomeNetworkPath()
    var networkPathAvailable: Bool? { networkPath.available }
    @Published var offlineAccess: OfflineAccess?
    var checkStartedAt: Date?
    let accessNow: () -> Date
    @Published var expiredAccess: OfflineAccess?
    var expiryTask: Task<Void, Never>?
    var cleanupTask: Task<Void, Never>?
    var hasBootstrapAttempted = false
    @Published var siteRequestCount = 0
    var isBatteryHoldNavigationLoading: Bool { pendingBatteryHoldSiteID != nil && siteRequestCount > 0 }
    let forecastService: (any SolarForecastServing)?
    let solarHistory: SolarHistoryStore
    /// Every reader and writer of a site's solar setup goes through the server adapter.
    let solarSetup: ServerSolarLayoutRecords
    /// Full History access for the selected site. Absent in the demo.
    let siteHistory: SiteHistoryLifecycle?
    /// The server's onboarding progress and reveal for the selected site; the demo's is offline.
    let solarProgress: SolarSetupProgressModel
    /// What is on screen watching onboarding progress. See `setWatchingSolarSetup`.
    var solarSetupWatchers: Set<SolarSetupWatcher> = []
    /// Simulated health model for Demo Mode so house shading, soiling and aging can be previewed.
    let demoSolarHealth: SolarHealthModel?
    let solarSessionCleanup: SolarSessionCleanup
    /// The last sign-out could not remove every account file; the next authorization tries again.
    var solarCleanupPending = false
    var cleanupGeneration = 0
    let coordinatorFactory: CoordinatorFactory
    var coordinatorAuthSubscription: AnyCancellable?
    var sceneIsActive = false

    /// Identifies the attempt that owns the published site state. Every path that
    /// publishes sites claims one, and a superseded attempt discards its own result
    /// rather than overwriting a newer one. See `installAuthorizedSites`.
    var siteInstallGeneration = 0
    /// Set when the dashboard is discarded. The next site install or teardown supersedes it.
    var revokedHomeGeneration: Int?
    var awaitingDeletionCheck = false

    /// Orders gate reads: each `refreshGate` takes the next number, and an answer older than one
    /// already applied is dropped, so a slow stale read cannot undo a newer one.
    var gateRequestSerial = 0
    var appliedGateSerial = 0
    /// Whether the last readable sign-in gate offered passkeys; where sign-out lands until the next read.
    var passkeysAvailableHint = false
    var suppressPasskeyAfterSignOut = false

    init(
        configuration: AppConfiguration,
        api: any PWUsageApplicationAPI,
        now: @escaping () -> Date = Date.init,
        cadenceNow: @escaping () -> ContinuousClock.Instant = { ContinuousClock().now },
        userDefaults: UserDefaults = .standard,
        forecastService: (any SolarForecastServing)? = nil,
        coordinatorFactory: CoordinatorFactory? = nil,
        siteStore: SiteStore? = nil,
        authService: MobileAuthService? = nil,
        accountsAPI: (any AccountsAPI)? = nil,
        controlSiteStore: BatteryHoldControlSiteStore? = nil,
        liveActivities: BatteryHoldActivityCoordinator? = nil,
        solarHistory: SolarHistoryStore = .shared,
        solarSetup: ServerSolarLayoutRecords = .shared,
        historySync: SolarHistorySync? = nil,
        siteHistory: SiteHistoryLifecycle? = nil,
        solarProgress: SolarSetupProgressModel? = nil,
        demoSolarHealth: SolarHealthModel? = nil,
        sessionCleanup: SolarSessionCleanup? = nil,
        isDemo: Bool = false
    ) {
        accessNow = now
        self.isDemo = isDemo
        self.controlSiteStore = controlSiteStore
        self.liveActivities = liveActivities
        self.api = api
        jobsStores = SiteJobStores(transport: api, defaults: userDefaults)
        self.accountsAPI = accountsAPI
        apiOrigin = configuration.apiOrigin
        self.userDefaults = userDefaults
        self.siteStore = siteStore
        self.forecastService = forecastService
        self.solarHistory = solarHistory
        self.solarSetup = solarSetup
        let historySync = historySync ?? (forecastService != nil ? SolarHistorySync(
            history: solarHistory, api: api
        ) : nil)
        self.siteHistory = isDemo ? nil : siteHistory
        // The demo reads its offline setup and never nudges anything.
        self.solarProgress = solarProgress ?? SolarSetupProgressModel(records: solarSetup, api: isDemo ? nil : api)
        self.demoSolarHealth = isDemo ? demoSolarHealth : nil
        selectedTab = userDefaults.string(forKey: Self.selectedTabDefaultsKey).flatMap(AppTab.init(rawValue:)) ?? .home
        self.coordinatorFactory = coordinatorFactory ?? Self.makeDefaultCoordinatorFactory(
            DefaultCoordinatorDependencies(
                api: api,
                now: now,
                cadenceNow: cadenceNow,
                forecastService: forecastService,
                solarHistory: solarHistory,
                solarSetup: solarSetup,
                historySync: historySync
            )
        )
        let cleanup = sessionCleanup ?? SolarSessionCleanup(
            service: forecastService, historyStore: solarHistory, serverRecords: solarSetup
        )
        solarSessionCleanup = cleanup
        self.authService = authService ?? MobileAuthService(
            configuration: configuration, api: api, forecastCleanup: cleanup
        )
        observeSolarSetup(solarSetup)
        if restoreAccess() { restoreCachedSession() }
    }
}
