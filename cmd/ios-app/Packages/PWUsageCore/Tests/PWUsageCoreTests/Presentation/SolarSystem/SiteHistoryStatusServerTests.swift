import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

@Suite("Site history status from the server")
struct SiteHistoryStatusServerTests {
    private let scope = SolarForecastSiteScope(accountScopeID: "acct", siteID: "3f2b8c1e-5a47-4d0e-9b6a-1c2d3e4f5a6b")
    private let calendar = Calendar(identifier: .gregorian)

    private func status(_ edit: (inout [String: Any]) -> Void = { _ in }) throws -> SiteHistoryStatus {
        SiteHistoryStatus(
            scope: scope, server: try ServerProgressFixture.system(edit), siteID: scope.siteID, calendar: calendar)
    }

    @Test func statusFromServerFixture() throws {
        let status = try status()
        let system = try ServerProgressFixture.system()
        #expect(status.onboarding?.phase == .active)
        #expect(status.onboarding?.nextAttemptAt == system.onboarding?.nextAttemptAt)
        #expect(status.throttledUntil == system.presentation.teslaRetryAfter)
        #expect(status.downloadedDays == 10)
        #expect(status.producingDays == 9)
        #expect(status.clearDays == 4)
        #expect(status.days.count == 10)
        #expect(status.days.first == SiteHistoryStatus.Day(day: "2026-11-19", type: .clear))
        #expect(status.wedge == .fitted(azimuthRange90: [165, 195]))
        #expect(status.location == .exact)
        #expect(status.latitude == 37.77)
        #expect(status.hasUsableLayout)
        #expect(status.isRevealOwed)
    }

    @Test func runningIsStillActiveAndNoWedgeIsStylized() throws {
        let status = try status { root in
            ServerProgressFixture.set(&root, "onboarding", "status", "running")
            ServerProgressFixture.set(&root, "presentation", "wedgeAzimuthRange90", NSNull())
        }
        #expect(status.onboarding?.phase == .active)
        #expect(status.wedge == .stylized(clearDays: 4))
    }

    @Test func noRevealIsOwedWithoutALayout() throws {
        let status = try status { root in
            ServerProgressFixture.dropLayout(&root)
            ServerProgressFixture.set(&root, "presentation", "revealOwed", true)
        }
        #expect(!status.isRevealOwed)
    }

    @Test func pausedMapsToNeedsReconnect() throws {
        let status = try status { root in
            ServerProgressFixture.set(&root, "onboarding", "status", "paused")
            ServerProgressFixture.set(&root, "onboarding", "pauseReason", "reconnect_tesla")
        }
        #expect(status.onboarding?.phase == .paused(.reconnectTesla))
        let presentation = SiteHistoryPresentation(status: status, now: .now)
        #expect(presentation.phase == .needsReconnect)
        #expect(presentation.action == .reconnectTesla)
    }

    @Test func teslaRetryShowsWaiting() throws {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let status = try status { root in
            ServerProgressFixture.dropLayout(&root)
            ServerProgressFixture.set(&root, "onboarding", "nextAttemptAt", NSNull())
            ServerProgressFixture.set(
                &root, "presentation", "teslaRetryAfter",
                ServerProgressFixture.timestamp(now.addingTimeInterval(900)))
        }
        let presentation = SiteHistoryPresentation(status: status, now: now)
        #expect(presentation.phase == .waiting)
        #expect(presentation.statusLine.hasPrefix("Tesla is limiting requests."))
    }

    @Test func anUnknownFinishReasonFallsToTheDefaultCopy() throws {
        let status = try status { root in
            ServerProgressFixture.dropLayout(&root)
            ServerProgressFixture.set(&root, "onboarding", "status", "finished")
            ServerProgressFixture.set(&root, "onboarding", "finishReason", "something_new")
        }
        #expect(status.onboarding?.phase == .finished(.unknown))
        let presentation = SiteHistoryPresentation(status: status, now: .now)
        #expect(presentation.phase == .unavailable)
        #expect(presentation.statusLine == "Not enough clear days to find a layout yet")
    }

    @Test func noOnboardingYetStartsSoon() throws {
        let status = try status { root in
            ServerProgressFixture.dropLayout(&root)
            root["onboarding"] = NSNull()
            ServerProgressFixture.set(&root, "presentation", "days", [Any]())
            ServerProgressFixture.set(&root, "presentation", "downloadedDays", 0)
            ServerProgressFixture.set(&root, "presentation", "producingDays", 0)
            ServerProgressFixture.set(&root, "presentation", "clearDays", 0)
            ServerProgressFixture.set(&root, "presentation", "teslaRetryAfter", NSNull())
        }
        let presentation = SiteHistoryPresentation(status: status, now: .now)
        #expect(presentation.phase == .loading)
        #expect(presentation.statusLine == "Starts soon")
    }
}
