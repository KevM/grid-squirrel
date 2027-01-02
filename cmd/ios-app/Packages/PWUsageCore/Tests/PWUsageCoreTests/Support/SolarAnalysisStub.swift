import Foundation
import PWUsageCore
#if SWIFT_PACKAGE
    @testable import PWUsagePresentation
#else
    @testable import PWUsage
#endif

/// Shared by the snapshot tests and the dashboard integration harness.
@MainActor
class SolarAnalysisStub: SolarAnalysisAPI {
    var offline = false
    var denied = false
    var returnsPending = false
    var includesHealth = false
    var holdRequests = false
    var pending: CheckedContinuation<Void, Never>?
    var analysisRequests: [String] = []

    func completeRequest() {
        pending?.resume()
        pending = nil
    }

    func fetchSolarAnalysis(siteID: String) async throws -> SolarAnalysisSnapshot? {
        analysisRequests.append(siteID)
        if holdRequests { await withCheckedContinuation { pending = $0 } }
        if offline { throw URLError(.notConnectedToInternet) }
        if denied { throw PWUsageAPIError.signInRequired }
        if returnsPending { return nil }
        let figures = #"""
        {"costs":{"recorded":10,"batteryFixed":15,"solarAlone":20,"noSolar":25,
                  "solarAloneActual":20,"noSolarActual":25},
         "daysWithData":4,"daysInPeriod":4,"coverageGaps":[],"estimatedDays":0}
        """#
        let health = includesHealth ? #"""
        "solarHealth":{"report":{"source":"detected","allFindings":[],"dailyRatios":[],
          "shading":{"entries":[]},"dirtLevel":{"isActive":false},
          "changeOverTime":{"years":[],"months":[],"hasEnoughHistoryForTrend":false}}},
        """# : ""
        let body = """
        {"snapshot":{\(health)"currency":"USD","computedAt":"2026-12-04T11:23:01.464Z",
          "savings":{"cycle":\(figures),"cycleStart":1796083200,"cycleEnd":1798761600,
            "year":\(figures),"lifetime":\(figures)}}}
        """
        return try SolarAnalysisSnapshot.decoder().decode(SolarAnalysisResponse.self, from: Data(body.utf8)).snapshot
    }
}
