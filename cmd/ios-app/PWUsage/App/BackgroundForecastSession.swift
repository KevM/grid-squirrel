import PWUsageCore

/// A headless refresh follows the saved home, even when no dashboard is installed.
@MainActor
struct BackgroundForecastSession: Equatable {
    let scope: SolarForecastSiteScope
    private let generation: Int

    init?(_ model: PWUsageAppModel) {
        let defaults = model.userDefaults
        guard !Task.isCancelled, !model.isSigningOut, model.expiredAccess == nil,
              let account = defaults.string(forKey: PWUsageAppModel.accountScopeDefaultsKey), !account.isEmpty,
              let site = defaults.string(forKey: PWUsageAppModel.selectedSiteDefaultsKey), !site.isEmpty else {
            return nil
        }
        scope = SolarForecastSiteScope(accountScopeID: account, siteID: site)
        generation = model.siteInstallGeneration
    }

    func isCurrent(in model: PWUsageAppModel) -> Bool {
        Self(model) == self
    }
}
