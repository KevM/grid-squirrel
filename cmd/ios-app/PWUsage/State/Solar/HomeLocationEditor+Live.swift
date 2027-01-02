import PWUsageCore

extension HomeLocationEditor {
    convenience init(coordinator: DashboardCoordinator) {
        let site = coordinator.selectedSiteID
        let generation = coordinator.siteGeneration
        self.init(
            current: { coordinator.isCurrentSession(siteID: site, generation: generation) },
            locate: {
                await coordinator.shareHomeLocation(confirmedSiteID: site, provider: DeviceHomeLocationProvider())
            },
            save: { await coordinator.saveHomeLocation($0, confirmedSiteID: site) })
    }
}
