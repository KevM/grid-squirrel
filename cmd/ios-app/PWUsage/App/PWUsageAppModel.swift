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
    /// The Jobs store for each site this session opened. Sign-out ends each so late replies can't save again.
    /// Not published: views reach a store through `loadProfileStore(siteID:)` during body.
    var jobsStores: [String: LoadProfileStore] = [:]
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
    @Published var networkPathAvailable: Bool?
    var pathLossGeneration: Int?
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

    /// Retries until a terminal state is reached. The `.task` that drives this is
    /// cancelled when the view disappears, which can land inside
    /// `installAuthorizedSites` and leave the screen on the spinner, so a
    /// latch set on entry would strand it with no way back. A generation token
    /// instead: a retry is free to run alongside the attempt it supersedes, and
    /// the older one cannot publish.
    func bootstrap(rejectedSiteID: String? = nil) async {
        guard !isSigningOut else { return }
        enforceAccess()
        await finishHomeCleanup()
        hasBootstrapAttempted = true
        // A held-back screen (a gate, a verified session) only re-reads the gate.
        guard canBootstrap else {
            await refreshGate()
            return
        }
        siteRequestCount += 1
        defer { siteRequestCount -= 1 }
        // The gate read and the sites fetch go out together so a cold launch costs one round trip.
        // The generation is claimed first: a gate that holds the sites back bumps it, so the fetch
        // result is then discarded rather than published over the gate.
        let generation = claimSiteInstall()
        async let gateRead = readGate()
        let fetched: Result<[MobileSite], any Error>
        do {
            fetched = try await .success(api.fetchSites())
        } catch {
            fetched = .failure(error)
        }
        let result = await gateRead
        guard generation == siteInstallGeneration, canBootstrap else { return }
        switch fetched {
        case let .success(availableSites):
            // A conflicting list must not restart polling the same rejected home in a loop.
            if let rejectedSiteID, availableSites.contains(where: { $0.id == rejectedSiteID }) {
                screenState = .unavailable
                return
            }
            await installAuthorizedSites(availableSites, generation: generation, gateRead: result)
        case let .failure(error): await handleBootstrapError(error, generation: generation)
        }
    }

    /// A verified signed-in session is already loaded; only the transient states retry.
    private var canBootstrap: Bool {
        switch screenState {
        case .signedIn: !sessionVerified
        case .signedOut, .unavailable, .accountGate: false
        case .bootstrapping, .noSites: true
        }
    }

    private func handleBootstrapError(_ error: any Error, generation: Int) async {
        guard generation == siteInstallGeneration else { return }
        if case .updateRequired(let requirement) = error as? PWUsageAPIError {
            requireAppUpdate(requirement)
            return
        }
        if let apiError = error as? PWUsageAPIError, apiError == .signInRequired {
            let message = pendingBatteryHoldSiteID != nil ? "Your session expired. Sign in to continue." : nil
            await invalidateSession(message: message)
            return
        }
        if coordinator == nil { screenState = .unavailable }
        coordinator?.launchSiteCheckFailed()
        if pendingBatteryHoldSiteID != nil {
            batteryHoldNavigationMessage =
                "Could not verify this control’s site. Check your connection and try again."
        }
    }

    func scenePhaseChanged(isActive: Bool) {
        sceneIsActive = isActive
        if isActive, enforceAccess() {
            Task { await bootstrap() }
            return
        }
        defer { updateSiteHistory() }
        if isActive, hasBootstrapAttempted { Task { await refreshGateAfterForeground() } }
        if !isActive { coordinator?.scenePhaseChanged(isActive: false) }
        if sessionVerified, isActive {
            coordinator?.scenePhaseChanged(isActive: true)
            liveActivities?.reconcileInBackground()
            if selectedSiteNeedsBillingDay { Task { await refreshBillingDays() } }
        }
    }

    func signIn() async {
        if isDemo { return presentDemoSheet() }
        guard allowsTeslaSignIn, !isSigningIn, !isSigningOut else { return }
        isSigningIn = true
        signInMessage = nil
        defer { isSigningIn = false }
        siteRequestCount += 1
        defer { siteRequestCount -= 1 }
        let generation = claimSiteInstall()
        do {
            try await completeSignIn(generation: generation)
        } catch let error as PWUsageAPIError {
            guard generation == siteInstallGeneration else { return }
            if case .updateRequired(let requirement) = error {
                requireAppUpdate(requirement)
            } else if error == .signInRequired {
                await invalidateSession(message: "Sign-in expired. Try again.")
            } else if authService.isAuthenticated {
                screenState = .unavailable
                signInMessage =
                    "You’re signed in, but \(Brand.name) could not load your sites. "
                        + "Check your connection and try again."
            } else {
                screenState = .signedOut
                signInMessage = "Could not complete sign-in. Try again."
            }
        } catch let error as MobileAuthService.AuthError {
            screenState = .signedOut
            // The server has accounts on, but this launch could not see it: re-read so the account sign-in shows.
            if error == .accountSignInRequired { _ = await refreshGate() }
            signInMessage = Self.signInMessage(for: error)
        } catch {
            screenState = .signedOut
            signInMessage = "Could not connect to \(Brand.name). Try again."
        }
    }

    private func completeSignIn(generation: Int) async throws {
        try await legacySignIn()
        guard generation == siteInstallGeneration, !Task.isCancelled else { return }
        let availableSites = try await api.fetchSites()
        await installAuthorizedSites(availableSites, generation: generation)
        _ = await refreshGate()
    }

    static func signInMessage(for error: MobileAuthService.AuthError) -> String? {
        switch error {
        case .cancelled: nil
        case .connectUnavailable: "Something changed while connecting. Try again."
        case .accountSignInRequired: "This account signs in with its email or a passkey."
        case let .connectRefused(refusal): refusal.message
        case .noSites:
            "Tesla sign-in worked, but this account has no Powerwall access. "
                + "If someone removed your access in Tesla, ask them to add you again."
        default: "Could not complete sign-in. Try again."
        }
    }

    /// Reauthorization is optional while the dashboard session is still valid.
    /// Only an authorized API rejecting that session should send the user out.
    func reconnectTesla() async {
        if isDemo { return presentDemoSheet() }
        guard screenState == .signedIn, !isSigningIn else { return }
        isSigningIn = true
        signInMessage = nil
        defer { isSigningIn = false }
        siteRequestCount += 1
        defer { siteRequestCount -= 1 }
        let generation = claimSiteInstall()
        let wasAuthenticated = authService.isAuthenticated
        let screen = screenState
        do {
            try await runTeslaLogin()
        } catch {
            guard generation == siteInstallGeneration else { return }
            // A failed handoff exchange clears the service's local auth flag,
            // even though it does not clear the existing dashboard cookie.
            if wasAuthenticated { authService.restoreAuthenticatedSession() }
            let message = await connectFailureMessage(error, fallback: "Could not reconnect Tesla. Try again.")
            // A gate read that moved to another screen already owns the message; this one is for the old screen.
            if screenState == screen { signInMessage = message }
            return
        }
        guard generation == siteInstallGeneration else { return }
        coordinator?.requiresTeslaCommandReauthorization = false
        await siteHistory?.fullHistory.refresh()
        await reloadSitesAfterSignIn()
        // Only a fresh reading clears the reconnect screen. Stay "Connecting…" until it
        // lands, or the screen offers its button again after the auth sheet closes.
        // The app is asking, not the person: recovery joins the restored poll and imports no history.
        if let coordinator, coordinator.requiresTeslaReconnect, coordinator.canRequestAccountData {
            await coordinator.refreshAll(trigger: .automaticRecovery)
        }
    }

    /// A failed sites load keeps the session when the device is signed in or, with accounts on, the
    /// server just confirmed it; Tesla's sign-in screen would be wrong for an account session.
    private var keepsSession: Bool {
        expiredAccess != nil || authService.isAuthenticated || (accountsSignIn && gate == .ready)
    }

    func reloadUngatedSites() async {
        siteRequestCount += 1
        defer { siteRequestCount -= 1 }
        let generation = claimSiteInstall()
        do {
            let availableSites = try await api.fetchSites()
            await installAuthorizedSites(availableSites, generation: generation)
        } catch PWUsageAPIError.updateRequired(let requirement) {
            guard generation == siteInstallGeneration else { return }
            requireAppUpdate(requirement)
        } catch let error as PWUsageAPIError where error == .signInRequired {
            guard generation == siteInstallGeneration else { return }
            await invalidateSession(message: "Your session expired. Sign in to continue.")
        } catch {
            guard generation == siteInstallGeneration else { return }
            if coordinator == nil { screenState = keepsSession ? .unavailable : .signedOut }
            enterOfflineMode()
            if pendingBatteryHoldSiteID != nil {
                batteryHoldNavigationMessage =
                    "Could not verify this control’s site. Check your connection and try again."
            }
        }
    }
}
