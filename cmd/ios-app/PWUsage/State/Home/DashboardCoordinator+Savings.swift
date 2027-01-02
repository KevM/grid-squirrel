import Foundation
import PWUsageCore

extension DashboardCoordinator {
    func presentedSavings(forCycle cycle: SavingsCycle? = nil) -> SavingsState {
        guard solarAnalysis.usesServer else { return savings }
        return solarAnalysis.savings(forCycle: cycle)
    }

    /// Recomputes cached savings from `overrideTimeline` (if provided) or the stored rate-plan timeline.
    func refreshSavings(timeline overrideTimeline: SiteTariffsTimelineResponse? = nil) async {
        let siteID = selectedSiteID
        let generation = siteGeneration
        guard let scope = tariffScope(siteID: siteID) else {
            savingsTimeline = nil
            savings = .notReady(.noTimeline)
            return
        }
        var timeline = overrideTimeline
        if timeline == nil {
            timeline = await tariffRepository.saved(for: scope)?.timeline ?? savingsTimeline
            guard generation == siteGeneration, !Task.isCancelled else { return }
        }
        if timeline == nil, canRequestAccountData {
            timeline = try? await revalidateTariffTimeline()
        }
        guard !Task.isCancelled, siteGeneration == generation else { return }
        savingsTimeline = timeline
        guard !solarAnalysis.usesServer else { return }
        let updated = await savingsModel.refresh(
            scope: scope,
            timeline: timeline,
            billingDay: billingDay,
            now: now()
        )
        guard !Task.isCancelled, siteGeneration == generation else { return }
        savings = updated
    }

    func syncSavingsFlows(for response: MobileBillResponse, generation: Int) async {
        guard !solarAnalysis.usesServer, let accountScopeID, let daysAPI = api as? any SiteDaysAPI,
              let request = SavingsFlowSync.Request(bill: response, accountScopeID: accountScopeID, now: now())
        else { return }
        let siteID = response.site.id
        await savingsFlowSync.start(request, history: history, api: daysAPI) { [weak self] in
            self?.isCurrentSession(siteID: siteID, generation: generation) == true
        } refresh: { [weak self] in
            guard let self else { return }
            await refreshSavings()
            guard isCurrentSession(siteID: siteID, generation: generation), !Task.isCancelled else { return }
            await refreshTodayFlowDay()
            guard isCurrentSession(siteID: siteID, generation: generation), !Task.isCancelled else { return }
            await refreshUsualDailyUse()
        }
    }

    /// Saves the system costs and recomputes savings from the returned timeline; returns an error message on failure.
    func saveSystemCosts(_ request: SystemCostsWriteRequest) async -> String? {
        do {
            let timeline = try await putSystemCosts(request)
            await refreshSavings(timeline: timeline)
            await solarAnalysis.refresh()
            return nil
        } catch {
            return error.localizedDescription
        }
    }
}

extension SolarHistoryStore: SavingsFlowReading {}
