import Foundation
import PWUsageCore

@MainActor
protocol MembershipDashboard: AnyObject {
    var canRequestAccountData: Bool { get }
}

/// The dashboard identity and selected site must both survive verification.
@MainActor
protocol HomeMembershipSession: SiteSession {
    associatedtype Dashboard: MembershipDashboard
    var coordinator: Dashboard? { get }
    var selectedSiteID: String? { get }
    var sites: [MobileSite] { get set }
    var networkPathAvailable: Bool? { get }
    var sceneIsActive: Bool { get }
    func removeLostHomes() async
}

extension HomeMembershipSession {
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

    private func checkMembership(_ dashboard: Dashboard) async -> Bool {
        guard coordinator === dashboard, !isSigningOut, !isDemo else { return false }
        guard sessionVerified else {
            await reloadSitesAfterSignIn()
            return sessionVerified
        }
        return await checkAuthorizedHomes(dashboard)
    }

    private func checkAuthorizedHomes(_ dashboard: Dashboard) async -> Bool {
        let generation = siteInstallGeneration
        siteRequestCount += 1
        defer { siteRequestCount -= 1 }
        do {
            let authorized = try await fetchSessionSites()
            guard generation == siteInstallGeneration, coordinator === dashboard else { return false }
            let homes = AuthorizedHomes(authorized)
            guard let updated = homes.updatingNotices(in: sites) else {
                await removeLostHomes()
                return false
            }
            if updated != sites { sites = updated }
            return true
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
}
