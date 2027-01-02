import PWUsageCore

extension EvCalendarSession: EvCalendarListForecast {
    func verifiedGeneration(for siteID: String) -> Int? {
        guard canRequestAccountData, siteID == selectedSiteID else { return nil }
        return siteGeneration
    }

    var syncedSubscriptions: [EvCalendarSubscription] { forecast.live?.subscriptions ?? [] }

    func refreshSettingsTrips(_ model: EvCalendarSettingsModel) async {
        model.adoptSyncStatus(from: syncedSubscriptions)
        await refreshTripsIfNeeded(force: false)
    }

    func makeSettingsModel(siteID: String, generation: Int) -> EvCalendarSettingsModel {
        EvCalendarSettingsModel(
            siteID: siteID, api: api,
            refreshForecast: { [self] in
                guard isCurrent(siteID: siteID, generation: generation) else { return }
                await refreshAfterCalendarEdit(syncIfStale: false)
            },
            syncForecast: { afterEdit in
                guard self.isCurrent(siteID: siteID, generation: generation) else { return false }
                return await self.syncLinkedCalendars(afterEdit: afterEdit)
            },
            isCurrent: { self.isCurrent(siteID: siteID, generation: generation) },
            tripProgress: { updating in
                guard self.siteGeneration == generation else { return }
                self.editsInFlight += updating ? 1 : -1
            },
            applyPlaceResult: { [self, revision = locationRevision] in
                guard let forecast = $0.forecast else { return }
                await applyMutationForecast(forecast, generation: generation, revision: revision,
                                            trips: $0.trips)
            }
        )
    }
}
