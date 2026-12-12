import Foundation
import PWUsageCore

/// The full-history access calls. Both POST with no body and answer the same envelope, so the
/// caller learns the access state from either one. The conformance lives in `PWUsageAPI+Conformances.swift`.
extension PWUsageAPI {
    func recordSiteActivity(siteID: String) async throws -> HistoryAccess? {
        try await historyAccess(siteID: siteID, suffix: "activity")
    }

    func optInFullHistory(siteID: String) async throws -> HistoryAccess? {
        try await historyAccess(siteID: siteID, suffix: "history/opt-in")
    }

    private func historyAccess(siteID: String, suffix: String) async throws -> HistoryAccess? {
        var request = URLRequest(url: try makeSiteURL(siteID: siteID, suffix: suffix))
        request.httpMethod = "POST"
        let data = try await perform(request)
        do {
            return try MobileContractDecoder.make().decode(HistoryAccessBody.self, from: data).access
        } catch {
            throw PWUsageAPIError.invalidResponse
        }
    }
}
