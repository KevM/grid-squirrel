import Foundation
import PWUsageCore

extension PWUsageAppModel {
    /// Independent of dashboard polling and the offline grant's expiry.
    func watchMembership() async {
        guard !isDemo else { return }
        while !Task.isCancelled {
            do { try await Task.sleep(for: .seconds(300)) } catch { return }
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

    /// A site's 401 can mean that one home was removed from a valid account.
    /// Only the account gate or the account-wide sites endpoint can end the session.
    @discardableResult
    func checkMembership(_ dashboard: DashboardCoordinator) async -> Bool {
        guard coordinator === dashboard, !isSigningOut, !isDemo else { return false }
        if dashboard.requiresSignIn {
            await refreshGate()
            guard coordinator === dashboard, !isSigningOut, dashboard.requiresSignIn else { return false }
        }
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
                await removeLostHomes(remaining: ids)
            } else if dashboard.requiresSignIn {
                // Conflicting answers: avoid endlessly retrying the rejected endpoint.
                await hideRejectedHome()
            } else {
                return true
            }
        } catch {
            guard generation == siteInstallGeneration, coordinator === dashboard else { return false }
            if error as? PWUsageAPIError == .signInRequired {
                await sessionExpired()
            } else if dashboard.requiresSignIn {
                await hideRejectedHome()
            } else {
                enterOfflineMode()
            }
        }
        return false
    }

    private func hideRejectedHome() async {
        discardHome()
        screenState = .unavailable
        await finishHomeCleanup()
    }

    func removeLostHomes(remaining: Set<String>) async {
        let names = sites.filter { !remaining.contains($0.id) }.map(\.name)
        discardHome()
        let generation = siteInstallGeneration
        await bootstrap()
        if screenState == .signedIn, siteInstallGeneration == generation + 1, !names.isEmpty {
            removedHomesMessage = "You no longer have access to \(names.formatted(.list(type: .and)))."
        }
    }
}
