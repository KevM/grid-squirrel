import Foundation
import PWUsageCore

extension DashboardCoordinator {
    var solarScope: SolarForecastSiteScope? {
        accountScopeID.map { SolarForecastSiteScope(accountScopeID: $0, siteID: selectedSiteID) }
    }

    func billProjectionIsPending(at now: Date) -> Bool {
        canRequestAccountData && solar.billProjectionIsPending(at: now)
    }

    func refreshSolarForecast(manual: Bool) async {
        await loadSolarPlanningDetail(manual: manual, purpose: .forecastOnly)
    }

    func loadSolarPlanningDetail(manual: Bool, purpose: SolarForecastModel.Purpose = .planning) async {
        guard canRequestAccountData else { return }
        let siteID = selectedSiteID
        let planning = planningAPI.map { api in
            { @MainActor @Sendable [self] in await forecastInput(siteID: siteID, api: api) }
        }
        await solar.refresh(purpose: purpose, manual: manual, planning: planning)
    }

    private func forecastInput(
        siteID: String, api: any MobileLoadPlanningDataAPI
    ) async -> SolarForecastModel.PlanningInput {
        let before = billSuccessGeneration
        async let billRefresh: Void = refreshBill(trigger: .screenAppearance)
        let outcome = await planningContext(siteID: siteID, api: api)
        await billRefresh
        return .init(context: outcome.context, unavailableReason: outcome.unavailableReason,
                     billSucceeded: billSuccessGeneration > before || billIsFresh(at: now()),
                     billSiteID: bill.response?.site.id, billTimeZone: bill.response?.site.timezone)
    }

    /// The layout record for `scope` changed (a new server body arrived): look the layout up again so
    /// the forecast follows it.
    func solarSetupChanged(scope: SolarForecastSiteScope) {
        guard scope == solarScope, canRequestAccountData, solar.historyEnabled else { return }
        solar.invalidateLayout()
        Task { [weak self] in
            guard let self, scope == solarScope, canRequestAccountData, solar.historyEnabled else { return }
            await loadTimingDetailAppeared(surface: nil)
        }
    }

    func configureHistorySync() {
        // Whichever path ran the sync (forecast actuals, layout lookup), the week card's usual use follows it.
        historySync?.onSynced = { [weak self] scope in
            guard let self, scope == solarScope else { return }
            Task { [weak self] in await self?.refreshUsualDailyUse() }
        }
        historySync?.onHistoryDisabled = { [weak self] scope in
            guard let self, scope == solarScope else { return }
            let needsReload = solar.historyDisabled()
            if needsReload {
                Task { [weak self] in
                    guard let self, scope == solarScope else { return }
                    await loadTimingDetailAppeared(surface: nil)
                }
            }
        }
    }
}
