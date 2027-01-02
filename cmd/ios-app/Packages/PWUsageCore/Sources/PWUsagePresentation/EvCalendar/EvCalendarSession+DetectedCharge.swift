import Foundation
import PWUsageCore

extension EvCalendarSession {
    @discardableResult
    func confirmCharge(
        vehicleJobID: String, socPct: Double, chargeEndedAt: String, profileStore: LoadProfileStore? = nil
    ) async -> Bool {
        guard canRequestAccountData, let api else { return false }
        let siteID = selectedSiteID
        let generation = siteGeneration
        do {
            await profileStore?.waitUntilIdle()
            guard isCurrent(siteID: siteID, generation: generation),
                  profileStore == nil || profileStore?.siteID == siteID else { return false }
            let revision = locationRevision
            let confirmation = try await api.confirmDetectedEvCharge(
                siteID: siteID,
                vehicleJobID: vehicleJobID,
                socPct: socPct,
                chargeEndedAt: chargeEndedAt
            )
            guard isCurrent(siteID: siteID, generation: generation) else { return false }
            profileStore?.applyConfirmedCharge(jobs: confirmation.jobs, siteID: siteID)
            await applyMutationForecast(confirmation.forecast, generation: generation, revision: revision)
            return true
        } catch {
            guard generation == siteGeneration, siteID == selectedSiteID else { return false }
            forecast.errorMessage = (error as? PWUsageAPIError)?.errorDescription ?? "Could not confirm charge."
            return false
        }
    }

    func dismissCharge(chargeEndedAt: String) async {
        guard canRequestAccountData, let api else { return }
        let siteID = selectedSiteID
        let generation = siteGeneration
        do {
            let revision = locationRevision
            let forecast = try await api.dismissDetectedEvCharge(
                siteID: siteID,
                chargeEndedAt: chargeEndedAt
            )
            guard isCurrent(siteID: siteID, generation: generation) else { return }
            await applyMutationForecast(forecast, generation: generation, revision: revision)
        } catch {
            guard generation == siteGeneration, siteID == selectedSiteID else { return }
            forecast.errorMessage = (error as? PWUsageAPIError)?.errorDescription ?? "Could not dismiss prompt."
        }
    }
}
