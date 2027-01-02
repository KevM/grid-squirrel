import Foundation
import PWUsageCore

extension PWUsageAPI: SolarAnalysisAPI {
    func fetchSolarAnalysis(siteID: String) async throws -> SolarAnalysisSnapshot? {
        let data = try await transport.get(makeSiteURL(siteID: siteID, suffix: "solar-analysis"))
        do {
            return try SolarAnalysisSnapshot.decoder().decode(SolarAnalysisResponse.self, from: data).snapshot
        } catch {
            throw PWUsageAPIError.invalidResponse
        }
    }
}
