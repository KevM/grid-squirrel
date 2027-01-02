import Foundation
import PWUsageCore

extension DashboardCoordinator: MembershipDashboard {}

extension PWUsageAppModel: HomeMembershipSession {
    func fetchSessionSites() async throws -> [MobileSite] {
        try await api.fetchSites()
    }

    /// A home request can be denied while the account remains valid. Invalidate
    /// saved access synchronously, even if the app quits during the account check.
    func homeRequestRejected() {
        guard !isDemo, !isSigningOut, let dashboard = coordinator else { return }
        let rejected = dashboard.selectedSiteID
        let previous = sites
        // The coordinator is already publishing its invalidation. Detach it before
        // teardown so we do not publish requiresSignIn recursively.
        detachDashboard(alreadyInvalidated: true)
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
        let names = AuthorizedHomes(sites).removedNames(from: previous)
        if !names.isEmpty {
            removedHomesMessage = "You no longer have access to \(names.formatted(.list(type: .and)))."
        }
    }
}
