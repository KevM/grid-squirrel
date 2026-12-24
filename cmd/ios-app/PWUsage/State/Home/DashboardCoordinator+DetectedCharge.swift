import Foundation
import PWUsageCore

extension DashboardCoordinator {
    @discardableResult
    func confirmDetectedEvCharge(
        vehicleJobID: String, socPct: Double, chargeEndedAt: String, profileStore: LoadProfileStore? = nil
    ) async -> Bool {
        guard canRequestAccountData, let evCalendarAPI else { return false }
        let siteID = selectedSiteID
        let generation = siteGeneration
        do {
            await profileStore?.waitUntilIdle()
            guard generation == siteGeneration, siteID == selectedSiteID, canRequestAccountData,
                  profileStore == nil || profileStore?.siteID == siteID else { return false }
            let revision = evLocationRevision
            let confirmation = try await evCalendarAPI.confirmDetectedEvCharge(
                siteID: siteID,
                vehicleJobID: vehicleJobID,
                socPct: socPct,
                chargeEndedAt: chargeEndedAt
            )
            guard generation == siteGeneration, siteID == selectedSiteID, canRequestAccountData else { return false }
            profileStore?.applyConfirmedCharge(jobs: confirmation.jobs, siteID: siteID)
            guard revision == evLocationRevision else { return true }
            await applyEvCalendarForecast(confirmation.forecast, generation: generation)
            return true
        } catch {
            guard generation == siteGeneration, siteID == selectedSiteID else { return false }
            evCalendarError = (error as? PWUsageAPIError)?.errorDescription ?? "Could not confirm charge."
            return false
        }
    }

    func dismissDetectedEvCharge(chargeEndedAt: String) async {
        guard canRequestAccountData, let evCalendarAPI else { return }
        let siteID = selectedSiteID
        let generation = siteGeneration
        do {
            let revision = evLocationRevision
            let forecast = try await evCalendarAPI.dismissDetectedEvCharge(
                siteID: siteID,
                chargeEndedAt: chargeEndedAt
            )
            guard generation == siteGeneration, siteID == selectedSiteID, canRequestAccountData else { return }
            guard revision == evLocationRevision else { return }
            await applyEvCalendarForecast(forecast, generation: generation)
        } catch {
            guard generation == siteGeneration, siteID == selectedSiteID else { return }
            evCalendarError = (error as? PWUsageAPIError)?.errorDescription ?? "Could not dismiss prompt."
        }
    }
}
