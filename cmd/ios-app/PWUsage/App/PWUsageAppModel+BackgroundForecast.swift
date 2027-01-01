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
        guard !lowPowerMode, let service = forecastService,
              let session = BackgroundForecastSession(self) else { return false }
        let scope = session.scope
        let siteID = scope.siteID
        let isCurrent = { session.isCurrent(in: self) }
        do {
            guard await backgroundSessionAllows(siteID, using: backgroundAPI, isCurrent: isCurrent),
                  isCurrent() else { return false }
            let refresh = BackgroundForecastLoader(api: backgroundAPI, history: solarHistory, records: solarSetup)
            return try await refresh.load(scope: scope, service: service, now: now, isCurrent: isCurrent)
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
