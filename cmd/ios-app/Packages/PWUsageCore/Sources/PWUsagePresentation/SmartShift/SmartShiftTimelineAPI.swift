import PWUsageCore

@MainActor
protocol EvTimelineAPI: AnyObject {
    func fetchTimeline(siteID: String, jobID: String) async throws -> EvTimeline
}

@MainActor
protocol EvPreviewAPI: AnyObject {
    func preview(site: String, baseline: EvTimeline, focus: String,
                 edits: [EvChargeEdit]) async throws -> EvChargePreview
}

protocol ChargeChoiceStore {
    func choices(for scope: SolarForecastSiteScope) throws -> [String: EvSavedChargePlan]
    func saveChoice(_ choice: EvSavedChargePlan?, job: String, for scope: SolarForecastSiteScope) throws
}
