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
    @Published var pendingBatteryHoldSiteID: String?
    @Published var pendingSmartShiftRoute: SmartShiftLinkTarget?
    @Published var batteryHoldNavigationMessage: String?
    let controlSiteStore: BatteryHoldControlSiteStore?
    let liveActivities: BatteryHoldActivityCoordinator?
    /// The throwaway sample-home model behind "Try the demo". See `DemoSession`.
    let isDemo: Bool
    /// The In Demo Mode sheet: the bar opens it, and so does anything that
    /// would leave the sample home (an external launch, an account action).
    @Published var isDemoSheetPresented = false
    var sessionVerified = false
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
    let coordinatorFactory: CoordinatorFactory
    var coordinatorAuthSubscription: AnyCancellable?
    var sceneIsActive = false

    /// Identifies the attempt that owns the published site state. Every path that
    /// publishes sites claims one, and a superseded attempt discards its own result
    /// rather than overwriting a newer one. See `installAuthorizedSites`.
    var siteInstallGeneration = 0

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
        restoreCachedSession()
    }

    /// Retries until a terminal state is reached. The `.task` that drives this is
    /// cancelled when the view disappears, which can land inside
    /// `installAuthorizedSites` and leave the screen on the spinner, so a
    /// latch set on entry would strand it with no way back. A generation token
    /// instead: a retry is free to run alongside the attempt it supersedes, and
    /// the older one cannot publish.
    func bootstrap() async {
        hasBootstrapAttempted = true
        if await refreshGate() { return }
        guard canBootstrap else { return }
        siteRequestCount += 1
        defer { siteRequestCount -= 1 }
        let generation = claimSiteInstall()
        do {
            let availableSites = try await api.fetchSites()
            await installAuthorizedSites(availableSites, generation: generation)
        } catch {
            await handleBootstrapError(error, generation: generation)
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
        defer { updateSiteHistory() }
        if isActive, hasBootstrapAttempted { Task { await refreshGateAfterForeground() } }
        if sessionVerified {
            coordinator?.scenePhaseChanged(isActive: isActive)
            guard isActive else { return }
            liveActivities?.reconcileInBackground()
            if selectedSiteNeedsBillingDay { Task { await refreshBillingDays() } }
        } else if isActive, hasBootstrapAttempted, coordinator != nil, siteRequestCount == 0, !isGated {
            Task { await reloadSitesAfterSignIn() }
        }
    }

    func signIn() async {
        if isDemo { return presentDemoSheet() }
        guard !isSigningIn, !isSigningOut else { return }
        isSigningIn = true
        signInMessage = nil
        defer { isSigningIn = false }
        siteRequestCount += 1
        defer { siteRequestCount -= 1 }
        let generation = claimSiteInstall()
        do {
            try await authService.signIn()
            let availableSites = try await api.fetchSites()
            await installAuthorizedSites(availableSites, generation: generation)
            _ = await refreshGate()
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
            signInMessage = Self.signInMessage(for: error)
        } catch {
            screenState = .signedOut
            signInMessage = "Could not connect to \(Brand.name). Try again."
        }
    }

    static func signInMessage(for error: MobileAuthService.AuthError) -> String? {
        switch error {
        case .cancelled: nil
        case .connectUnavailable: "Something changed while connecting. Try again."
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
        do {
            try await runTeslaLogin()
        } catch {
            guard generation == siteInstallGeneration else { return }
            // A failed handoff exchange clears the service's local auth flag,
            // even though it does not clear the existing dashboard cookie.
            if wasAuthenticated { authService.restoreAuthenticatedSession() }
            signInMessage = await connectFailureMessage(error, fallback: "Could not reconnect Tesla. Try again.")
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

    /// The Tesla login sheet. With accounts on, a single-use ticket first ties the sheet to the
    /// signed-in account (the sheet shares no cookies with the app); off, it is today's sign-in.
    private func runTeslaLogin() async throws {
        guard accountsSignIn, let accountsAPI else { return try await authService.signIn() }
        let ticket = try await accountsAPI.connectTicket()
        try await authService.connectTesla(ticket: ticket)
    }

    /// The message for a failed Tesla login, or nil when the person cancelled. A refusal never ends
    /// the session; a ticket request the server answers 401 means the session is gone, so the gate
    /// is re-read.
    private func connectFailureMessage(_ error: Error, fallback: String) async -> String? {
        if let authError = error as? MobileAuthService.AuthError {
            switch authError {
            case .cancelled: return nil
            case .connectUnavailable, .connectRefused: return Self.signInMessage(for: authError)
            default: return fallback
            }
        }
        if accountsSignIn, Self.isUnauthorized(error) { await refreshGate() }
        return fallback
    }

    private static func isUnauthorized(_ error: Error) -> Bool {
        (error as? AccountsAPIError) == .rejected(statusCode: 401) || (error as? PWUsageAPIError) == .signInRequired
    }

    /// Connect or reconnect Tesla from the account gate screens.
    func connectTesla() async {
        if isDemo { return presentDemoSheet() }
        guard accountsSignIn, !isSigningIn, !isSigningOut else { return }
        isSigningIn = true
        signInMessage = nil
        defer { isSigningIn = false }
        let wasAuthenticated = authService.isAuthenticated
        do {
            try await runTeslaLogin()
        } catch {
            if wasAuthenticated { authService.restoreAuthenticatedSession() }
            signInMessage = await connectFailureMessage(error, fallback: "Could not connect Tesla. Try again.")
            return
        }
        if await refreshGate() { return }
        if !isGated { await reloadSitesAfterSignIn() }
    }

    func reloadSitesAfterSignIn() async {
        if pendingBatteryHoldSiteID != nil { batteryHoldNavigationMessage = nil }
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
            if coordinator == nil { screenState = authService.isAuthenticated ? .unavailable : .signedOut }
            coordinator?.launchSiteCheckFailed()
            if pendingBatteryHoldSiteID != nil {
                batteryHoldNavigationMessage =
                    "Could not verify this control’s site. Check your connection and try again."
            }
        }
    }

    private func restoreCachedSession() {
        guard let cachedSites = siteStore?.snapshot.sites, !cachedSites.isEmpty else { return }
        sites = cachedSites
        let savedID = userDefaults.string(forKey: Self.selectedSiteDefaultsKey)
        let chosen = cachedSites.first(where: { $0.id == savedID }) ?? cachedSites[0]
        selectedSiteID = chosen.id
        installCoordinator(siteID: chosen.id, accountScopeID: ensureAccountScopeID())
        screenState = .signedIn
    }
}
