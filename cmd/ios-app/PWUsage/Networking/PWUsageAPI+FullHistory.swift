import Foundation
import PWUsageCore

/// The full-history access calls. The two POSTs and the GET all answer the same envelope, so the caller
/// learns the access state from any of them. The conformance lives in `PWUsageAPI+Conformances.swift`.
extension PWUsageAPI {
    func recordSiteActivity(siteID: String) async throws -> HistoryAccess? {
        try await historyAccess(siteID: siteID, suffix: "activity", method: "POST")
    }

    func optInFullHistory(siteID: String) async throws -> HistoryAccess? {
        try await historyAccess(siteID: siteID, suffix: "history/opt-in", method: "POST")
    }

    func historyAccess(siteID: String) async throws -> HistoryAccess? {
        try await historyAccess(siteID: siteID, suffix: "history/access", method: "GET")
    }

    private func historyAccess(siteID: String, suffix: String, method: String) async throws -> HistoryAccess? {
        var request = URLRequest(url: try makeSiteURL(siteID: siteID, suffix: suffix))
        request.httpMethod = method
        let data = try await transport.perform(request)
        do {
            return try MobileContractDecoder.make().decode(HistoryAccessBody.self, from: data).access
        } catch {
            throw PWUsageAPIError.invalidResponse
        }
    }
}
