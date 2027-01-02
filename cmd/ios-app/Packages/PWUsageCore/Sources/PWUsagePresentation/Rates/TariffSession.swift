import Foundation
import PWUsageCore

/// A request keeps the original home and authorization generation across cache and network waits.
@MainActor
struct TariffSession {
    let siteID: String
    let scope: SolarForecastSiteScope?
    let api: any MobileTariffDataAPI
    let isCurrent: () -> Bool

    func checkAccess() throws {
        guard isCurrent(), !Task.isCancelled else { throw CancellationError() }
    }

    func query<Value>(_ action: (any MobileTariffDataAPI, String) async throws -> Value) async throws -> Value {
        try checkAccess()
        let result = try await action(api, siteID)
        try checkAccess()
        return result
    }

    func previewTeslaSync() async throws -> TeslaSyncPreviewDTO {
        try await query { _, siteID in
            try await teslaSyncAPI().previewTeslaSync(siteID: siteID)
        }
    }

    /// Verification may suspend while the selected home or connection changes.
    /// Recheck both before sending the exact fingerprint the owner reviewed.
    func commitTeslaSync(
        fingerprint: String, verify: (@MainActor (String) async throws -> Void)?,
        requiresReconnect: () -> Bool
    ) async throws -> TeslaSyncResultDTO {
        try await query { _, siteID in
            try await verify?(siteID)
            try checkAccess()
            guard !requiresReconnect() else { throw CancellationError() }
            return try await teslaSyncAPI().commitTeslaSync(siteID: siteID, fingerprint: fingerprint)
        }
    }

    private func teslaSyncAPI() throws -> any MobileTeslaSyncAPI {
        guard let syncAPI = api as? any MobileTeslaSyncAPI else { throw PWUsageAPIError.invalidResponse }
        return syncAPI
    }
}
