import PWUsageCore

/// Site loads and foreground checks share one publication generation. The app
/// owns installation, credential storage and dashboard effects.
@MainActor
protocol SiteSession: AccountGateSession, Sendable {
    var siteRequestCount: Int { get set }
    var siteInstallGeneration: Int { get }
    var revokedHomeGeneration: Int? { get }
    var awaitingDeletionCheck: Bool { get set }
    var sessionVerified: Bool { get }
    var hasExpiredAccess: Bool { get }
    var hasDashboard: Bool { get }
    var requiredUpdate: AppUpdateRequirement? { get set }

    func claimSiteInstall() -> Int
    func fetchSessionSites() async throws -> [MobileSite]
    func installAuthorizedSites(_ sites: [MobileSite], generation: Int, gateRead: AccountGateRead?) async
    func refreshAfterUpdate() async
    var keepsSession: Bool { get }
    var pendingBatteryHoldSiteID: String? { get }
    var batteryHoldNavigationMessage: String? { get set }
    func requireAppUpdate(_ requirement: AppUpdateRequirement)
    func enterOfflineMode()
    func launchSiteCheckFailed()
    func sessionExpired() async
}

extension SiteSession {
    func reloadUngatedSites() async {
        await loadSession(.reload)
    }

    func retryAfterUpdateRequired() async {
        await loadSession(.updateRetry)
    }

    /// Launch overlaps the gate and homes requests. Reload already has a gate decision.
    /// Claim before either request so a replacement or sign-out supersedes both replies.
    func loadSession(_ reason: SessionLoad) async {
        guard !isSigningOut else { return }
        siteRequestCount += 1
        defer { siteRequestCount -= 1 }
        let generation = claimSiteInstall()
        async let gate = launchGate(for: reason)
        let result: Result<[MobileSite], any Error>
        do {
            result = try await .success(fetchSessionSites())
        } catch {
            result = .failure(error)
        }
        let gateRead = await gate
        guard generation == siteInstallGeneration, !Task.isCancelled else { return }
        if case .launch = reason, !screenState.canBootstrap(verified: sessionVerified) { return }
        switch result {
        case .success(let available):
            if case .launch(let rejected?) = reason, available.contains(where: { $0.id == rejected }) {
                // Avoid restarting polling on a home whose endpoint already rejected this session.
                screenState = .unavailable
                return
            }
            if case .updateRetry = reason { requiredUpdate = nil }
            await installAuthorizedSites(available, generation: generation, gateRead: gateRead)
            guard case .updateRetry = reason, generation == siteInstallGeneration,
                  !Task.isCancelled, screenState == .signedIn, sessionVerified else { return }
            await refreshAfterUpdate()
        case .failure(let error):
            await handleSessionFailure(error, reason: reason)
        }
    }

    private func handleSessionFailure(_ error: any Error, reason: SessionLoad) async {
        switch reason.failure(error, hasControl: pendingBatteryHoldSiteID != nil, keepsSession: keepsSession) {
        case .requireUpdate(let requirement):
            requireAppUpdate(requirement)
            return
        case .invalidate(let message, let clearsUpdate):
            if clearsUpdate { requiredUpdate = nil }
            await invalidateSession(message: message, refreshStatus: true)
            return
        case .keepUpdate:
            return
        case .launchOffline:
            if !hasDashboard { screenState = .unavailable }
            launchSiteCheckFailed()
        case .reloadOffline(let fallback):
            if !hasDashboard { screenState = fallback }
            enterOfflineMode()
        }
        if pendingBatteryHoldSiteID != nil {
            batteryHoldNavigationMessage =
                "Could not verify this control’s site. Check your connection and try again."
        }
    }

    private func launchGate(for reason: SessionLoad) async -> AccountGateRead? {
        guard case .launch = reason else { return nil }
        return await readGate()
    }

    /// A gate that cleared while the app was away loads the sites the earlier gate held back.
    func refreshGateAfterForeground() async {
        if hasExpiredAccess {
            if siteRequestCount == 0 { await reloadSitesAfterSignIn() }
            return
        }
        await resumeAfterGateRead(await readGate())
    }

    private func resumeAfterGateRead(_ result: AccountGateRead) async {
        guard !isDemo, !isSigningOut, result != .superseded else { return }
        // Until a new install claims this generation, any outstanding site requests
        // predate the revocation and cannot restore the discarded dashboard.
        let resumeBootstrap = revokedHomeGeneration == siteInstallGeneration && screenState == .bootstrapping
        let refreshDashboard = (sessionVerified || hasDashboard) && siteRequestCount == 0
        if !isGated, resumeBootstrap || refreshDashboard {
            if case .applied(reloadedSites: true) = result { return }
            await reloadSitesAfterSignIn()
            if sessionVerified { awaitingDeletionCheck = false }
            return
        }
        guard awaitingDeletionCheck else { return }
        if case .applied = result, accountsSignIn {
            awaitingDeletionCheck = false
            return
        }
        // Legacy sign-in has no account gate. Only a rejected session ends local access.
        // A network failure keeps the check pending for the next foreground.
        let generation = siteInstallGeneration
        do {
            _ = try await fetchSessionSites()
            guard generation == siteInstallGeneration else { return }
            awaitingDeletionCheck = false
        } catch PWUsageAPIError.signInRequired {
            guard generation == siteInstallGeneration, awaitingDeletionCheck else { return }
            await sessionExpired()
        } catch {
            return
        }
    }
}
