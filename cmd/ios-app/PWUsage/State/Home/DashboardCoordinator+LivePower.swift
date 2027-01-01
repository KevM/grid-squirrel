import Foundation
import PWUsageCore

extension DashboardCoordinator {
    func livePowerVisibilityChanged(_ isVisible: Bool) {
        let generation = siteGeneration
        livePowerRefresh.setVisible(isVisible, foreground: isForeground) { [weak self] in
            guard let self, isForeground, generation == siteGeneration else { return }
            await refreshPower(force: false)
        }
    }

    func refreshPower(force: Bool) async {
        guard canRequestAccountData else { return }
        let generation = siteGeneration
        let siteID = selectedSiteID
        await livePowerRefresh.refresh(
            siteID: siteID, force: force,
            awaitingReading: powerAwaitsFetch, cadence: power.cadence
        ) { [self] result in
            guard generation == siteGeneration, canRequestAccountData else { return }
            recordAttempt(.power)
            switch result {
            case .success(let reading):
                publishPower(reading, siteID: siteID)
            case .failure(let error):
                handle(error, generation: generation, endpoint: .power)
            }
        }
    }

    private func publishPower(_ response: MobileLivePowerResponse, siteID: String) {
        let successTime = now()
        power.response = response
        power.lastSuccess = successTime
        power.isRestored = false
        power.isUnavailable = false
        power.freshReadingWait = nil
        let persistPower = siteStore?.power(siteID: siteID) == nil || !isForeground
        siteStore?.storePower(response, at: successTime, persistToDisk: persistPower)
        livePowerNeedsConnection = false
        teslaConnectionRestored()
    }
}
