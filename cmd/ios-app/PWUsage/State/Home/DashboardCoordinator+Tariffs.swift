import Foundation
import PWUsageCore

extension DashboardCoordinator {
    /// Load rate plan timeline only while this coordinator has verified site access. Rate Plans
    /// shows what this returns, so it waits for the inferred country to be reported: otherwise the
    /// screen would keep asking for a country the app already knows.
    func fetchTariffTimeline() async throws -> SiteTariffsTimelineResponse {
        guard let timeline = try await loadTariffs(conditional: false) else {
            throw PWUsageAPIError.invalidResponse
        }
        return timeline
    }

    @discardableResult
    func revalidateTariffTimeline() async throws -> SiteTariffsTimelineResponse? {
        try await loadTariffs(conditional: true)
    }

    func refreshTariffsFromTesla() async throws -> SiteTariffsTimelineResponse {
        try await runTariffRequest { api, siteID in try await api.refreshTariffsFromTesla(siteID: siteID) }
    }

    /// What Sync to Tesla would send now. Read-only.
    func previewTeslaSync() async throws -> TeslaSyncPreviewDTO {
        try await runTariffQuery { api, siteID in
            try await Self.teslaSyncAPI(api).previewTeslaSync(siteID: siteID)
        }
    }

    /// Sends the reviewed plan. The fingerprint must be the one the owner reviewed.
    func commitTeslaSync(fingerprint: String) async throws -> TeslaSyncResultDTO {
        let generation = siteGeneration
        return try await runTariffQuery { api, siteID in
            try await verifyCommandAccess?(siteID)
            guard generation == siteGeneration, canRequestAccountData, !Task.isCancelled,
                  !requiresTeslaReconnect else { throw CancellationError() }
            return try await Self.teslaSyncAPI(api).commitTeslaSync(siteID: siteID, fingerprint: fingerprint)
        }
    }

    private static func teslaSyncAPI(_ api: any MobileTariffDataAPI) throws -> any MobileTeslaSyncAPI {
        guard let syncAPI = api as? any MobileTeslaSyncAPI else { throw PWUsageAPIError.invalidResponse }
        return syncAPI
    }

    func createTariffPeriod(_ body: TariffPlanWriteRequest) async throws -> SiteTariffsTimelineResponse {
        try await runTariffRequest { api, siteID in try await api.createTariffPeriod(siteID: siteID, body: body) }
    }

    func updateTariffPeriod(periodID: Int, body: TariffPlanPatchRequest) async throws -> SiteTariffsTimelineResponse {
        try await runTariffRequest { api, siteID in
            try await api.updateTariffPeriod(siteID: siteID, periodID: periodID, body: body)
        }
    }

    func deleteTariffPeriod(periodID: Int) async throws -> SiteTariffsTimelineResponse {
        try await runTariffRequest { api, siteID in
            try await api.deleteTariffPeriod(siteID: siteID, periodID: periodID)
        }
    }

    func retryTariffReattribution() async throws -> SiteTariffsTimelineResponse {
        try await runTariffRequest { api, siteID in try await api.retryTariffReattribution(siteID: siteID) }
    }

    func putSystemCosts(_ body: SystemCostsWriteRequest) async throws -> SiteTariffsTimelineResponse {
        try await runTariffRequest { api, siteID in try await api.saveSystemCosts(siteID: siteID, body: body) }
    }

    func searchUtilities(query: String) async throws -> [String] {
        try await runTariffQuery { api, siteID in try await api.searchUtilities(siteID: siteID, query: query) }
    }

    func setUtility(name: String) async throws -> SiteTariffsTimelineResponse {
        try await runTariffRequest { api, siteID in try await api.setUtility(siteID: siteID, name: name) }
    }

    func skipUtility() async throws -> SiteTariffsTimelineResponse {
        try await runTariffRequest { api, siteID in try await api.skipUtility(siteID: siteID) }
    }

    func utilityPlans() async throws -> [UtilityPlanDTO] {
        try await runTariffQuery { api, siteID in try await api.utilityPlans(siteID: siteID) }
    }

    func setUtilityPlan(label: String) async throws -> SiteTariffsTimelineResponse {
        try await runTariffRequest { api, siteID in try await api.setUtilityPlan(siteID: siteID, label: label) }
    }

    func loadRateHistory() async throws -> RatePlanHistoryDTO {
        try await runTariffQuery { api, siteID in try await api.rateHistory(siteID: siteID) }
    }

    func saveRateHistory(_ periods: [RatePlanHistoryPeriod]) async throws -> SiteTariffsTimelineResponse {
        try await runTariffRequest { api, siteID in
            try await api.saveRateHistory(siteID: siteID, periods: periods)
        }
    }

    /// Builds the server's review of a change; nothing is saved.
    func previewTariffSelection(_ request: TariffSelectionRequest) async throws -> TariffSelectionPreviewResponse {
        try await runTariffQuery { api, siteID in
            try await api.previewTariffSelection(siteID: siteID, request: request).validating(siteID: siteID)
        }
    }

    /// Applies a reviewed change. A stale review throws `RatePlanSelectionError.reviewStale`.
    func commitTariffSelection(_ commit: TariffSelectionCommit) async throws -> TariffSelectionCommitResponse {
        try await mutateTariffs(timeline: \.timeline) { api, siteID in
            try await api.commitTariffSelection(siteID: siteID, commit: commit)
        }
    }

    func exportRatePlanAiHandoff() async throws -> TariffAiHandoffExportResponse {
        try await runTariffQuery { api, siteID in
            try await api.exportRatePlanAiHandoff(siteID: siteID)
        }
    }

    func previewRatePlanAiHandoff(rawInput: String) async throws -> TariffAiHandoffPreviewResponse {
        try await runTariffQuery { api, siteID in
            try await api.previewRatePlanAiHandoff(siteID: siteID, rawInput: rawInput).validating(siteID: siteID)
        }
    }

    func commitRatePlanAiHandoff(_ commit: TariffAiHandoffCommitRequest) async throws -> TariffAiHandoffCommitResponse {
        try await mutateTariffs(timeline: \.timeline) { api, siteID in
            try await api.commitRatePlanAiHandoff(siteID: siteID, commit: commit)
        }
    }

    /// Public plans in effect on `effectiveDate` (YYYY-MM-DD), with their full rates.
    func publicUtilityPlans(effectiveDate: String) async throws -> PublicUtilityPlansResponse {
        try await runTariffQuery { api, siteID in
            try await api.publicUtilityPlans(siteID: siteID, effectiveDate: effectiveDate)
        }
    }

    /// Stores the site's country. Only the code and its source are sent.
    func setSiteRateCountry(
        _ countryCode: String?,
        source: RateCountrySource = .owner
    ) async throws -> SiteTariffsTimelineResponse {
        let body = SiteRateCountryWriteRequest(countryCode: countryCode, source: source)
        return try await runTariffRequest { api, siteID in
            try await api.setSiteRateCountry(siteID: siteID, body: body)
        }
    }
}
