import Foundation
import PWUsageCore

extension PWUsageAppModel {
    /// A background launch does not bootstrap the dashboard or poll Tesla. Revalidate the
    /// already-saved account/site, then use the same forecast service as the foreground.
    func refreshBackgroundForecast() async {
        if enforceAccess() {
            await finishBackgroundDiscard()
            return
        }
        await finishHomeCleanup()
        guard !Task.isCancelled, !isSigningOut, !ProcessInfo.processInfo.isLowPowerModeEnabled,
              let backgroundAPI = try? BackgroundSolarForecastRefresh.api() else { return }
        _ = await refreshBackgroundForecast(
            using: backgroundAPI, now: Date(), lowPowerMode: ProcessInfo.processInfo.isLowPowerModeEnabled
        )
    }

    func refreshBackgroundForecast(
        using backgroundAPI: any PWUsageApplicationAPI,
        now: Date,
        lowPowerMode: Bool
    ) async -> Bool {
        guard expiredAccess == nil, !lowPowerMode, !Task.isCancelled, !isSigningOut,
              let service = forecastService,
              let account = userDefaults.string(forKey: Self.accountScopeDefaultsKey), !account.isEmpty,
              let siteID = userDefaults.string(forKey: Self.selectedSiteDefaultsKey), !siteID.isEmpty else {
            return false
        }
        let generation = siteInstallGeneration
        let isCurrent = {
            !Task.isCancelled && !self.isSigningOut && self.siteInstallGeneration == generation
                && self.userDefaults.string(forKey: Self.accountScopeDefaultsKey) == account
                && self.userDefaults.string(forKey: Self.selectedSiteDefaultsKey) == siteID
        }
        do {
            guard await backgroundSessionAllows(siteID, using: backgroundAPI, isCurrent: isCurrent),
                  isCurrent() else { return false }
            let scope = SolarForecastSiteScope(accountScopeID: account, siteID: siteID)
            let isEnabled = try? await solarHistory.isEnabled(scope: scope)
            let isSynced = (try? await solarHistory.isSynced(scope: scope, within: 86_400, now: now)) == true
            guard let record = try await solarSetup.record(scope: scope), isCurrent(),
                  case .enabled(let location?, let layout?, _) = record.response(historyEnabled: true) else {
                return false
            }
            // Recheck a saved denial because it may predate removal of the beta gate.
            if !isSynced || isEnabled == false {
                let syncResult = try? await solarHistory.sync(scope: scope, api: backgroundAPI, now: now)
                guard isCurrent(), case .synced = syncResult else { return false }
            }
            let context = try await backgroundAPI.fetchLoadPlanningContext(siteID: siteID)
                .validating(siteID: siteID, now: now)
            let hours = (try? await solarHistory.hourlyActuals(scope: scope, now: now)) ?? []
            guard isCurrent(), let zone = TimeZone(identifier: context.site.timezone) else { return false }
            let end = SiteTimeZone(zone).startOfDay(addingDays: 2, to: now)
            guard end > now else { return false }
            let request = SolarForecastRequest(
                scope: scope, siteTimeZone: zone, window: DateInterval(start: now, end: end),
                manual: false, layout: layout, location: location, automaticOnly: true
            )
            guard isCurrent() else { return false }
            let publication = await service.publication(for: request, actuals: hours)
            return isCurrent() && publication != nil
        } catch {
            return false
        }
    }

    private func finishBackgroundDiscard() async {
        let generation = siteInstallGeneration
        await finishHomeCleanup()
        // Discarding the home supersedes an in-flight foreground gate read.
        // Let a fresh foreground task recover even if the forecast is cancelled.
        guard sceneIsActive else { return }
        Task {
            guard self.sceneIsActive, self.siteInstallGeneration == generation,
                  self.screenState == .bootstrapping, !self.isSigningOut else { return }
            await self.bootstrap()
        }
    }

    /// A rejected session ends access. A removed home also invalidates its saved readings.
    private func backgroundSessionAllows(
        _ siteID: String, using backgroundAPI: any PWUsageApplicationAPI, isCurrent: () -> Bool
    ) async -> Bool {
        do {
            let sites = try await backgroundAPI.fetchSites()
            guard isCurrent() else { return false }
            let authorized = Set(sites.map(\.id))
            guard authorized.contains(siteID), offlineAccess?.siteIDs.isSubset(of: authorized) != false else {
                if offlineAccess != nil {
                    discardHome()
                    await finishBackgroundDiscard()
                }
                return false
            }
            return true
        } catch PWUsageAPIError.signInRequired {
            if isCurrent() { await invalidateSession(message: nil, refreshStatus: false) }
            return false
        } catch {
            return false
        }
    }
}
