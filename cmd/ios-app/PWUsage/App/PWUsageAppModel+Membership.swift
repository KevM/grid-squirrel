import Foundation
import PWUsageCore

extension PWUsageAppModel {
    var needsMembershipRetry: Bool {
        screenState == .signedIn && !sessionVerified && networkPathAvailable != false
    }

    /// Independent of dashboard polling and the offline grant's expiry.
    func watchMembership(sleep: (Duration) async throws -> Void = { try await Task.sleep(for: $0) }) async {
        guard !isDemo else { return }
        var retryDelay = 20
        while !Task.isCancelled {
            let retry = needsMembershipRetry
            let delay = retry ? retryDelay : 300
            retryDelay = retry ? min(300, retryDelay * 2) : 20
            do { try await sleep(.seconds(delay)) } catch { return }
            guard !Task.isCancelled else { return }
            await checkForegroundMembership()
        }
    }

    func checkForegroundMembership() async {
        guard sceneIsActive, siteRequestCount == 0, networkPathAvailable != false || sessionVerified else { return }
        _ = await verifyRefreshAccess()
    }

    /// A sheet can disappear as soon as we clear the home. Finish cleanup even if
    /// SwiftUI cancels its refresh task, but never refresh a replacement dashboard.
    func verifyRefreshAccess() async -> Bool {
        if isDemo { return true }
        guard screenState == .signedIn, !isSigningOut, let dashboard = coordinator else { return false }
        let siteID = selectedSiteID
        let checked = await Task { await checkMembership(dashboard) }.value
        return checked && !Task.isCancelled && coordinator === dashboard && selectedSiteID == siteID
            && sessionVerified && dashboard.canRequestAccountData
    }

    private func checkMembership(_ dashboard: DashboardCoordinator) async -> Bool {
        guard coordinator === dashboard, !isSigningOut, !isDemo else { return false }
        guard sessionVerified else {
            await reloadSitesAfterSignIn()
            return sessionVerified
        }
        return await checkAuthorizedHomes(dashboard)
    }

    private func checkAuthorizedHomes(_ dashboard: DashboardCoordinator) async -> Bool {
        let generation = siteInstallGeneration
        siteRequestCount += 1
        defer { siteRequestCount -= 1 }
        do {
            let authorized = try await api.fetchSites()
            guard generation == siteInstallGeneration, coordinator === dashboard else { return false }
            let ids = Set(authorized.map(\.id))
            if sites.contains(where: { !ids.contains($0.id) }) {
                await removeLostHomes()
            } else {
                let keys = authorized.reduce(into: [String: String]()) { $0[$1.id] = $1.homeAdminNoticeKey }
                for index in sites.indices {
                    let key = keys[sites[index].id]
                    if sites[index].homeAdminNoticeKey != key {
                        sites[index].homeAdminNoticeKey = key
                    }
                }
                return true
            }
        } catch {
            guard generation == siteInstallGeneration, coordinator === dashboard else { return false }
            if error as? PWUsageAPIError == .signInRequired {
                await sessionExpired()
            } else {
                enterOfflineMode()
            }
        }
        return false
    }

    /// A home request can be denied while the account remains valid. Invalidate
    /// saved access synchronously, even if the app quits during the account check.
    func homeRequestRejected() {
        guard !isDemo, !isSigningOut, let dashboard = coordinator else { return }
        let rejected = dashboard.selectedSiteID
        let previous = sites
        // The coordinator is already publishing its invalidation. Detach it before
        // teardown so we do not publish requiresSignIn recursively.
        coordinatorAuthSubscription = nil
        dashboard.scenePhaseChanged(isActive: false)
        coordinator = nil
        discardHome()
        let generation = siteInstallGeneration
        Task {
            guard generation == siteInstallGeneration else { return }
            await reloadAfterRemoval(previous: previous, rejected: rejected)
        }
    }

    func removeLostHomes() async {
        let previous = sites
        discardHome()
        await reloadAfterRemoval(previous: previous, rejected: nil)
    }

    private func reloadAfterRemoval(previous: [MobileSite], rejected: String?) async {
        let generation = siteInstallGeneration
        await bootstrap(rejectedSiteID: rejected)
        guard screenState == .signedIn, siteInstallGeneration == generation + 1 else { return }
        let remaining = Set(sites.map(\.id))
        let names = previous.filter { !remaining.contains($0.id) }.map(\.name)
        if !names.isEmpty {
            removedHomesMessage = "You no longer have access to \(names.formatted(.list(type: .and)))."
        }
    }
}
