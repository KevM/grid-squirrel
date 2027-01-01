import Foundation
import PWUsageCore

struct TariffTimelineActions: Sendable {
    var load: @MainActor () async throws -> SiteTariffsTimelineResponse
    var refreshFromTesla: @MainActor () async throws -> SiteTariffsTimelineResponse
    var createPeriod: @MainActor (TariffPlanWriteRequest) async throws -> SiteTariffsTimelineResponse
    var updatePeriod: @MainActor (Int, TariffPlanPatchRequest) async throws -> SiteTariffsTimelineResponse
    var deletePeriod: @MainActor (Int) async throws -> SiteTariffsTimelineResponse
    var retryReattribution: @MainActor () async throws -> SiteTariffsTimelineResponse
    var searchUtilities: @MainActor (String) async throws -> [String]
    var setUtility: @MainActor (String) async throws -> Void
    var skipUtility: @MainActor () async throws -> Void
    var utilityPlans: @MainActor () async throws -> [UtilityPlanDTO]
    var setUtilityPlan: @MainActor (String) async throws -> Void
    var loadRateHistory: @MainActor () async throws -> RatePlanHistoryDTO
    var saveRateHistory: @MainActor ([RatePlanHistoryPeriod]) async throws -> SiteTariffsTimelineResponse
    var siteCountryInference: @MainActor () async -> SiteCountryInference = { .noLocation }
    var previewTeslaSync: @MainActor () async throws -> TeslaSyncPreviewDTO = {
        throw PWUsageAPIError.invalidResponse
    }
    var commitTeslaSync: @MainActor (String) async throws -> TeslaSyncResultDTO = { _ in
        throw PWUsageAPIError.invalidResponse
    }
    /// The owner's explicit country choice, which always wins over inference.
    var setSiteCountry: @MainActor (String) async throws -> SiteTariffsTimelineResponse = { _ in
        throw PWUsageAPIError.invalidResponse
    }
    var previewSelection: @MainActor (TariffSelectionRequest) async throws -> TariffSelectionPreviewResponse = { _ in
        throw PWUsageAPIError.invalidResponse
    }
    var commitSelection: @MainActor (TariffSelectionCommit) async throws -> TariffSelectionCommitResponse = { _ in
        throw PWUsageAPIError.invalidResponse
    }
    var publicPlans: @MainActor (String) async throws -> PublicUtilityPlansResponse = { _ in
        throw PWUsageAPIError.invalidResponse
    }
    var exportAiHandoff: @MainActor () async throws -> TariffAiHandoffExportResponse = {
        throw PWUsageAPIError.invalidResponse
    }
    var previewAiHandoff: @MainActor (String) async throws -> TariffAiHandoffPreviewResponse = { _ in
        throw PWUsageAPIError.invalidResponse
    }
    var commitAiHandoff: @MainActor (TariffAiHandoffCommitRequest) async throws
        -> TariffAiHandoffCommitResponse = { _ in
            throw PWUsageAPIError.invalidResponse
        }

    /// Sync to Tesla: a preview, then a commit of the reviewed fingerprint. The read-only pull refreshes
    /// PWUsage's copy of Tesla's plan; a missing timeline is refetched.
    var teslaSync: TeslaSyncActions {
        TeslaSyncActions(
            preview: previewTeslaSync, commit: commitTeslaSync, refreshTimeline: load, pullFromTesla: refreshFromTesla
        )
    }

    var selection: RatePlanSelectionActions {
        RatePlanSelectionActions(preview: previewSelection, commit: commitSelection)
    }

    var aiHandoff: RatePlanAiHandoffActions {
        RatePlanAiHandoffActions(
            exportMarkdown: exportAiHandoff,
            preview: previewAiHandoff,
            commit: commitAiHandoff
        )
    }
}
