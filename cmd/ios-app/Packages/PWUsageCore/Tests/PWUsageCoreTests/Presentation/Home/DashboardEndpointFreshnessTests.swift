import Foundation
@testable import PWUsagePresentation
import Testing

@Suite("Dashboard endpoint freshness")
struct DashboardEndpointFreshnessTests {
    @Test("The fifteen-minute boundary includes the last second of eligibility")
    func boundary() {
        let start = Date.now
        var endpoint = DashboardEndpointState<Int>()
        endpoint.restore(42, savedAt: start)
        endpoint.assessFreshness(at: start.addingTimeInterval(900), seenUntil: nil)
        #expect(endpoint.freshReadingWait == nil)
        #expect(endpoint.cadence.lastAttempt == nil)
        endpoint.assessFreshness(at: start.addingTimeInterval(901), seenUntil: nil)
        #expect(endpoint.awaitsFetch)
        #expect(endpoint.response == 42)
    }

    @Test("Only a previously shown reading gets credit for the time on screen")
    func seenReading() {
        let now = Date.now
        var endpoint = DashboardEndpointState<Int>()
        endpoint.restore(42, savedAt: now.addingTimeInterval(-3600))
        endpoint.assessFreshness(at: now, seenUntil: now)
        #expect(!endpoint.awaitsFetch)
        endpoint.assessFreshness(at: now, seenUntil: nil)
        endpoint.assessFreshness(at: now.addingTimeInterval(10), seenUntil: now)
        #expect(endpoint.freshReadingWait == FreshReadingWait(since: now))
    }

    @Test("Offline retry restarts missing cards without hiding saved values")
    func offlineRetry() {
        let now = Date.now
        var endpoint = DashboardEndpointState<Int>()
        endpoint.settleOffline(at: now)
        #expect(!endpoint.awaitsFetch)
        #expect(endpoint.freshReadingWait?.hasFailed == true)
        let retry = now.addingTimeInterval(20)
        endpoint.retryIfFailed(at: retry)
        endpoint.retryIfFailed(at: retry.addingTimeInterval(1))
        #expect(endpoint.freshReadingWait == FreshReadingWait(since: retry))
        endpoint.restore(42, savedAt: now)
        endpoint.settleOffline(at: retry)
        endpoint.retryIfFailed(at: retry)
        #expect(endpoint.freshReadingWait == nil)
    }
}
