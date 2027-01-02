import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

@MainActor
struct SiteSessionTests {
    private final class Dashboard: MembershipDashboard {
        var canRequestAccountData = true
    }

    private final class Session: HomeMembershipSession {
        var coordinator: Dashboard? = Dashboard()
        var sites = [MobileSite(id: "home", name: "Home", utility: "Utility")]
        var selectedSiteID: String? = "home"
        var networkPathAvailable: Bool?
        var sceneIsActive = false
        var screenState = SessionScreen.signedIn
        var gateSession = AccountGateState()
        var authStatus: AuthStatus?
        var accountsAPI: (any AccountsAPI)?
        var isDemo = false
        var isSigningOut = false
        var hasLocalSessionToEnd = true
        var siteRequestCount = 0
        var siteInstallGeneration = 0
        var revokedHomeGeneration: Int?
        var awaitingDeletionCheck = false
        var sessionVerified = true
        var hasExpiredAccess = false
        var hasDashboard: Bool { coordinator != nil }
        var requiredUpdate: AppUpdateRequirement?
        var sitesError: (any Error)?
        var pending: CheckedContinuation<Void, Never>?
        var holdSites = false
        var fetchCount = 0
        var refreshCount = 0
        var expiryCount = 0
        var removed = false
        var authorized: [MobileSite]?

        func fetchSessionSites() async throws -> [MobileSite] {
            fetchCount += 1
            if holdSites { await withCheckedContinuation { pending = $0 } }
            if let sitesError { throw sitesError }
            return authorized ?? sites
        }

        func resumeSites() {
            let request = pending
            pending = nil
            request?.resume()
        }

        func claimSiteInstall() -> Int {
            siteInstallGeneration += 1
            return siteInstallGeneration
        }

        func installAuthorizedSites(_ available: [MobileSite], generation _: Int, gateRead _: AccountGateRead?) async {
            sites = available
            sessionVerified = true
            screenState = .signedIn
            coordinator?.canRequestAccountData = true
        }

        var keepsSession = true
        var pendingBatteryHoldSiteID: String?
        var batteryHoldNavigationMessage: String?
        func requireAppUpdate(_ requirement: AppUpdateRequirement) { requiredUpdate = requirement }
        func launchSiteCheckFailed() { enterOfflineMode() }

        func reloadSitesAfterSignIn() async { await reloadUngatedSites() }
        func refreshAfterUpdate() async { refreshCount += 1 }
        func sessionExpired() async {
            expiryCount += 1
            screenState = .signedOut
        }
        func removeLostHomes() async { removed = true }
        func enterOfflineMode() {
            sessionVerified = false
            coordinator?.canRequestAccountData = false
        }
        func invalidateSession(message _: String?, refreshStatus _: Bool) async { await sessionExpired() }
        func restoreGateSession() {}
        func prepareForGate(_: AuthGate) { siteInstallGeneration += 1 }
    }

    private var updateGate: AppUpdateRequirement {
        AppUpdateRequirement(minVersion: "9.0", storeURL: nil, message: "Update required")
    }

    @Test("An unreachable home list stops a manual refresh without ending the account")
    func membershipOffline() async throws {
        let model = Session()
        model.sitesError = URLError(.timedOut)
        #expect(await !model.verifyRefreshAccess())
        #expect(!model.sessionVerified)
        #expect(model.expiryCount == 0)
        model.sitesError = nil
        #expect(await model.verifyRefreshAccess())
    }

    @Test("A pull that finishes after switching homes cannot refresh the new selection")
    func switchDuringCheck() async throws {
        let model = Session()
        model.sites.append(MobileSite(id: "b", name: "Cabin", utility: "Other"))
        let count = model.fetchCount
        model.holdSites = true
        defer { model.resumeSites() }
        let refresh = Task { await model.verifyRefreshAccess() }
        try await eventually { model.fetchCount > count }
        model.selectedSiteID = "b"
        model.resumeSites()
        #expect(await !refresh.value)
        #expect(model.selectedSiteID == "b")
    }

    @Test("A failed manual check interrupts the idle schedule and backs off until verified")
    func manualMembershipRetry() async throws {
        let model = Session()
        model.sceneIsActive = true
        model.sitesError = PWUsageAPIError.recoverableServerError(statusCode: 503)
        #expect(!model.needsMembershipRetry)
        #expect(await !model.verifyRefreshAccess())
        #expect(model.needsMembershipRetry)
        var delays: [Duration] = []
        await model.watchMembership { delay in
            delays.append(delay)
            if delays.count == 2 { model.sitesError = nil }
            if delays.count == 3 { throw CancellationError() }
        }
        #expect(delays == [.seconds(20), .seconds(40), .seconds(300)])
        #expect(model.coordinator?.canRequestAccountData == true)
    }

    @Test("An idle server error retries soon and recovers without another path change")
    func idleMembershipRetry() async throws {
        let model = Session()
        model.sceneIsActive = true
        model.sitesError = PWUsageAPIError.recoverableServerError(statusCode: 503)
        var delays: [Duration] = []
        await model.watchMembership { delay in
            delays.append(delay)
            if delays.count == 2 { model.sitesError = nil }
            if delays.count == 3 { throw CancellationError() }
        }
        #expect(delays == [.seconds(300), .seconds(20), .seconds(300)])
        #expect(model.coordinator?.canRequestAccountData == true)
    }

    @Test("A superseded retry cannot restore an update gate or expire a replacement session", arguments: [true, false])
    func supersededUpdateRetry(requiresUpdate: Bool) async throws {
        let model = Session()
        model.requiredUpdate = updateGate
        model.holdSites = true
        let retry = Task { await model.retryAfterUpdateRequired() }
        try await eventually { model.fetchCount == 1 }
        #expect(model.siteRequestCount == 1)
        model.holdSites = false
        await model.retryAfterUpdateRequired()
        #expect(model.requiredUpdate == nil)
        model.sitesError = requiresUpdate ? PWUsageAPIError.updateRequired(updateGate) : PWUsageAPIError.signInRequired
        model.resumeSites()
        await retry.value
        #expect(model.requiredUpdate == nil)
        #expect(model.screenState == .signedIn)
        #expect(model.refreshCount == 1)
        #expect(model.expiryCount == 0)
        #expect(model.siteRequestCount == 0)
    }

    @Test("Failed update checks retain the gate until compatibility is confirmed")
    func retryUpdateAfterTransportFailure() async throws {
        let model = Session()
        model.requiredUpdate = updateGate
        model.sitesError = URLError(.timedOut)
        await model.retryAfterUpdateRequired()
        #expect(model.requiredUpdate == updateGate)
        #expect(model.siteRequestCount == 0)
        model.sitesError = nil
        await model.retryAfterUpdateRequired()
        #expect(model.requiredUpdate == nil)
        #expect(model.sessionVerified)
    }

    @Test("A late deletion check cannot invalidate a replacement session")
    func staleDeletionCheckIsIgnored() async throws {
        let model = Session()
        model.awaitingDeletionCheck = true
        model.holdSites = true
        let count = model.fetchCount
        let check = Task { await model.refreshGateAfterForeground() }
        try await eventually { model.fetchCount > count }
        _ = model.claimSiteInstall()
        model.sitesError = PWUsageAPIError.signInRequired
        model.resumeSites()
        await check.value
        #expect(model.screenState == .signedIn)
        #expect(model.expiryCount == 0)
    }

    @Test("Returning without deleting keeps the session")
    func cancelledDeletionPreservesSession() async throws {
        let model = Session()
        model.awaitingDeletionCheck = true
        await model.refreshGateAfterForeground()
        #expect(!model.awaitingDeletionCheck)
        #expect(model.screenState == .signedIn)
        #expect(model.expiryCount == 0)
    }

    @Test("A rejected home cannot restart its dashboard from the launch response")
    func rejectedHome() async {
        let model = Session()
        model.screenState = .bootstrapping
        await model.loadSession(.launch(rejectedSiteID: "home"))
        #expect(model.screenState == .unavailable)
        #expect(model.siteRequestCount == 0)
    }

    @Test("An obsolete membership failure cannot expire the replacement dashboard")
    func replacedDashboard() async throws {
        let model = Session()
        model.holdSites = true
        defer { model.resumeSites() }
        let check = Task { await model.verifyRefreshAccess() }
        try await eventually { model.pending != nil }
        model.coordinator = Dashboard()
        model.sitesError = PWUsageAPIError.signInRequired
        model.resumeSites()
        #expect(await !check.value)
        #expect(model.expiryCount == 0)
        #expect(model.siteRequestCount == 0)
    }

    @Test("A deleted home stops refresh even when the caller is cancelled")
    func finishCleanup() async throws {
        let model = Session()
        model.holdSites = true
        defer { model.resumeSites() }
        let check = Task { await model.verifyRefreshAccess() }
        try await eventually { model.pending != nil }
        check.cancel()
        model.authorized = []
        model.resumeSites()
        #expect(await !check.value)
        #expect(model.removed)
    }

    @Test("Retry intervals stop growing at five minutes")
    func cappedBackoff() async {
        let model = Session()
        model.sessionVerified = false
        var delays: [Duration] = []
        await model.watchMembership { delay in
            delays.append(delay)
            if delays.count == 7 { throw CancellationError() }
        }
        #expect(delays == [20, 40, 80, 160, 300, 300, 300].map { Duration.seconds($0) })
    }
}
