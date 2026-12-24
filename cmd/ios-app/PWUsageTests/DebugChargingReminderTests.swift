import Foundation
@testable import PWUsage
import PWUsageCore
import Testing
import UserNotifications

#if DEBUG
    @MainActor
    @Suite("Debug charging reminders")
    struct DebugChargingReminderTests {
        @Test("A test opens Smart Shift without replacing a real reminder or needing a forecast")
        func testReminder() async throws {
            let center = SpyNotificationCenter()
            center.pendingIDs = ["ev-charge-home-car"]
            let scheduler = EvChargeNotificationScheduler(center: center)
            let beta = URL(string: "https://beta.gridsquirrel.app")
            #expect(await scheduler.scheduleTestReminder(siteID: "home", apiOrigin: beta))
            let request = try #require(center.addedRequests.first)
            let trigger = try #require(request.trigger as? UNTimeIntervalNotificationTrigger)
            #expect(request.content.title.hasPrefix("Test · Example EV"))
            #expect(request.content.body.contains("80%"))
            #expect(trigger.timeInterval == 10)
            #expect(!trigger.repeats)
            #expect(request.content.sound != nil)
            let raw = try #require(request.content.userInfo["deepLink"] as? String)
            let url = try #require(URL(string: raw))
            let target = try #require(SmartShiftLink.target(from: url))
            #expect(target.siteID == "home")
            #expect(target.jobID == nil)
            let local = URL(string: "http://localhost:5173")
            #expect(await scheduler.scheduleTestReminder(siteID: "home", apiOrigin: local))
            #expect(center.pendingIDs == ["ev-charge-home-car", "ev-charge-test"])
            await scheduler.clearAllNotifications()
            #expect(center.pendingIDs.isEmpty)
        }

        @Test("Preview uses the planner’s wording and vehicle link only for the selected home")
        func previewPlan() async throws {
            let center = SpyNotificationCenter()
            let scheduler = EvChargeNotificationScheduler(center: center)
            let beta = URL(string: "https://beta.gridsquirrel.app")
            let forecast = EvChargeNotificationSchedulerTests().makeForecast()
            let now = try #require(ISO8601DateFormatter().date(from: "2026-12-07T18:00:00Z"))
            let plan = try #require(EvChargeNotificationPlanner.planNotifications(
                siteID: forecast.siteId, forecast: forecast, now: now, deliveredCycleKeys: []
            ).first)
            _ = await scheduler.scheduleTestReminder(
                siteID: forecast.siteId, apiOrigin: beta, forecast: forecast, now: now
            )
            let content = try #require(center.addedRequests.first?.content)
            #expect(content.title == "Test · " + plan.title)
            #expect(content.body == plan.body)
            #expect(content.userInfo["deepLink"] as? String == plan.deepLinkURL.absoluteString)
            _ = await scheduler.scheduleTestReminder(siteID: "other", apiOrigin: beta, forecast: forecast, now: now)
            #expect(center.addedRequests.last?.content.title.hasPrefix("Test · Example EV") == true)
        }

        @Test("No test reminders for production, demo or missing permission")
        func testReminderUnavailable() async {
            let center = SpyNotificationCenter()
            let scheduler = EvChargeNotificationScheduler(center: center)
            for origin in [nil, URL(string: "https://pwusage.fm.rodeo"), URL(string: "https://gridsquirrel.app")] {
                #expect(await scheduler.scheduleTestReminder(siteID: "home", apiOrigin: origin) == false)
            }
            center.status = .denied
            let beta = URL(string: "https://beta.gridsquirrel.app")
            #expect(await scheduler.scheduleTestReminder(siteID: "home", apiOrigin: beta) == false)
            #expect(center.addedRequests.isEmpty)
            #expect(center.requestAuthorizationCount == 0)
        }
    }
#endif
