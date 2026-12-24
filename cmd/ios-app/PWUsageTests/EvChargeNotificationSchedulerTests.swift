import Foundation
@testable import PWUsage
import PWUsageCore
import Testing
import UserNotifications

@MainActor
private final class SpyNotificationCenter: EvChargeNotificationCenter {
    var status: UNAuthorizationStatus = .authorized
    var holdAdd = false
    var adding: CheckedContinuation<Void, Never>?
    var pendingIDs: [String] = []
    var deliveredIDs: [String] = []
    private(set) var addedRequests: [UNNotificationRequest] = []
    private(set) var removedIDs: [String] = []
    private(set) var requestAuthorizationCount = 0

    func authorizationStatus() async -> UNAuthorizationStatus { status }

    func requestAuthorization() async throws -> Bool {
        requestAuthorizationCount += 1
        status = .authorized
        return true
    }

    func pendingNotificationIdentifiers() async -> [String] { pendingIDs }

    func deliveredNotificationIdentifiers() async -> [String] { deliveredIDs }

    func removeDeliveredNotifications(withIdentifiers identifiers: [String]) {
        deliveredIDs.removeAll { identifiers.contains($0) }
    }

    func addNotificationRequest(_ request: UNNotificationRequest) async throws {
        if holdAdd { await withCheckedContinuation { adding = $0 } }
        addedRequests.append(request)
        if !pendingIDs.contains(request.identifier) { pendingIDs.append(request.identifier) }
    }

    func removePendingNotificationRequests(withIdentifiers identifiers: [String]) {
        removedIDs.append(contentsOf: identifiers)
        pendingIDs.removeAll { identifiers.contains($0) }
    }
}

@MainActor
@Suite("EV charge notification scheduler")
struct EvChargeNotificationSchedulerTests {
    func makeForecast(hasCalendars: Bool = true) -> EvCalendarForecast {
        let charge1 = EvPlannedChargeSession(
            startAt: "2026-12-07T23:30:00Z", endAt: "2026-12-08T04:00:00Z", deadlineAt: "2026-12-08T08:00:00Z",
            wallKwh: 26, fromSocPct: 45, toSocPct: 80, periodName: "Off-Peak",
            estimatedCost: 2.34, baselineCost: 6.50, estimatedSavings: 4.16,
            usesExportCushion: false, exportCushionKwh: 0, gridKwh: 26, coveredThroughDate: "2026-12-10"
        )
        let vehicle = EvVehicleChargePlan(
            vehicleJobId: "car-1", vehicleName: "Model Y", capacityKwh: 75,
            targetStateOfCharge: 80, comfortFloorPct: 20,
            estimatedSoc: EvVehicleCurrentSoc(
                socPct: 45, source: "manual", confidence: "anchored", recordedAt: "2026-12-07T12:00:00Z"
            ),
            status: "charge_planned", total10DayWallKwh: 30, coveredDays: 10,
            dailyTotals: [EvDailyDrivingTotal(date: "2026-12-08", totalWallKwh: 18, tripCount: 1)],
            charge1: charge1
        )
        return EvCalendarForecast(
            siteId: "site-1", timeZone: "UTC", currencyCode: "USD", hasCalendars: hasCalendars,
            subscriptions: [], vehicles: [vehicle],
            billSummary: EvCalendarBillSummary(
                hasPlannedCharges: true, totalPlannedWallKwh: 26, totalEstimatedCost: 2.34,
                totalExportCushionKwh: 0, totalGridKwh: 26, currencyCode: "USD"
            ),
            generatedAt: "2026-12-07T12:00:00Z"
        )
    }

    @Test("Sign out clears pending and delivered EV notifications only")
    func clearsAccountNotifications() async throws {
        let suite = "pwusage.test.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let center = SpyNotificationCenter()
        center.pendingIDs = ["ev-charge-site-car", "other-pending"]
        center.deliveredIDs = ["ev-charge-site-car", "other-delivered"]
        let scheduler = EvChargeNotificationScheduler(center: center, userDefaults: defaults)
        await scheduler.clearAllNotifications()
        #expect(center.pendingIDs == ["other-pending"])
        #expect(center.deliveredIDs == ["other-delivered"])
    }

    @Test("Schedules local notification with deep link and deduplicates same cycle")
    func schedulesOnceAndAttachesDeepLink() async throws {
        let suite = "pwusage.test.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }

        let center = SpyNotificationCenter()
        center.pendingIDs = ["ev-charge-site-1-stale-car"]
        let scheduler = EvChargeNotificationScheduler(center: center, userDefaults: defaults)
        let now = try #require(ISO8601DateFormatter().date(from: "2026-12-07T18:00:00Z"))
        let forecast = makeForecast()

        let status = await scheduler.sync(siteID: "site-1", forecast: forecast, now: now)
        #expect(status == .authorized)
        #expect(center.removedIDs == ["ev-charge-site-1-stale-car"])
        let req = try #require(center.addedRequests.first)
        #expect(Bundle.main.url(forResource: "ChargeTap", withExtension: "wav") != nil)
        #expect(req.content.sound == UNNotificationSound(named: UNNotificationSoundName("ChargeTap.wav")))
        #expect(req.content.userInfo["deepLink"] as? String == "pwusage://smart-shift?siteId=site-1&jobId=car-1")

        // Second sync before the notification fires preserves the pending notification without adding a duplicate.
        _ = await scheduler.sync(siteID: "site-1", forecast: forecast, now: now)
        #expect(center.addedRequests.count == 1)
        #expect(center.pendingIDs == ["ev-charge-site-1-car-1"])
        #expect(center.removedIDs == ["ev-charge-site-1-stale-car"])

        // When the charging window moves while still pending, replace the pending notification.
        let movedCharge = EvPlannedChargeSession(
            startAt: "2026-12-07T20:30:00Z", endAt: "2026-12-08T01:00:00Z", deadlineAt: "2026-12-08T08:00:00Z",
            wallKwh: 26, fromSocPct: 45, toSocPct: 80, periodName: "Off-Peak",
            estimatedCost: 2.10, baselineCost: 6.50, estimatedSavings: 4.40,
            usesExportCushion: false, exportCushionKwh: 0, gridKwh: 26, coveredThroughDate: "2026-12-10"
        )
        let movedVehicle = EvVehicleChargePlan(
            vehicleJobId: "car-1", vehicleName: "Model Y", capacityKwh: 75,
            targetStateOfCharge: 80, comfortFloorPct: 20,
            estimatedSoc: forecast.vehicles[0].estimatedSoc,
            status: "planned", total10DayWallKwh: 30, coveredDays: 10,
            dailyTotals: forecast.vehicles[0].dailyTotals,
            charge1: movedCharge
        )
        let movedForecast = EvCalendarForecast(
            siteId: forecast.siteId, timeZone: forecast.timeZone, currencyCode: forecast.currencyCode,
            hasCalendars: true, subscriptions: [], vehicles: [movedVehicle],
            billSummary: forecast.billSummary, generatedAt: forecast.generatedAt
        )
        _ = await scheduler.sync(siteID: "site-1", forecast: movedForecast, now: now)
        #expect(center.addedRequests.count == 2)
        #expect(center.pendingIDs == ["ev-charge-site-1-car-1"])

        // Once delivered (no longer pending), a subsequent sync does not reschedule the same cycle.
        center.pendingIDs.removeAll()
        _ = await scheduler.sync(siteID: "site-1", forecast: movedForecast, now: now)
        #expect(center.addedRequests.count == 2)
        #expect(center.pendingIDs.isEmpty)
    }

    @Test("Clears pending site notifications when authorization is denied")
    func clearsPendingWhenDenied() async throws {
        let suite = "pwusage.test.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }

        let center = SpyNotificationCenter()
        center.status = .denied
        center.pendingIDs = ["ev-charge-site-1-car-1"]
        let scheduler = EvChargeNotificationScheduler(center: center, userDefaults: defaults)
        let now = try #require(ISO8601DateFormatter().date(from: "2026-12-07T18:00:00Z"))

        let status = await scheduler.sync(siteID: "site-1", forecast: makeForecast(), now: now)
        #expect(status == .denied)
        #expect(center.removedIDs == ["ev-charge-site-1-car-1"])
        #expect(center.addedRequests.isEmpty)
    }

    @Test("Reschedules reminder when a cancelled charge becomes needed again")
    func reschedulesAfterExplicitCancellation() async throws {
        let suite = "pwusage.test.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }

        let center = SpyNotificationCenter()
        let scheduler = EvChargeNotificationScheduler(center: center, userDefaults: defaults)
        let now = try #require(ISO8601DateFormatter().date(from: "2026-12-07T18:00:00Z"))
        let planned = makeForecast()

        _ = await scheduler.sync(siteID: "site-1", forecast: planned, now: now)
        #expect(center.addedRequests.count == 1)
        #expect(center.pendingIDs == ["ev-charge-site-1-car-1"])

        // Forecast temporarily stops requiring a charge (e.g. tagged-only filter toggled on).
        let noChargeVehicle = EvVehicleChargePlan(
            vehicleJobId: "car-1", vehicleName: "Model Y", capacityKwh: 75,
            targetStateOfCharge: 80, comfortFloorPct: 20,
            estimatedSoc: planned.vehicles[0].estimatedSoc,
            status: "no_charge_needed", total10DayWallKwh: 0, coveredDays: 10,
            dailyTotals: [], charge1: nil
        )
        let noChargeForecast = EvCalendarForecast(
            siteId: planned.siteId, timeZone: planned.timeZone, currencyCode: planned.currencyCode,
            hasCalendars: true, subscriptions: [], vehicles: [noChargeVehicle],
            billSummary: planned.billSummary, generatedAt: planned.generatedAt
        )
        _ = await scheduler.sync(siteID: "site-1", forecast: noChargeForecast, now: now)
        #expect(center.removedIDs == ["ev-charge-site-1-car-1"])
        #expect(center.pendingIDs.isEmpty)

        // Same deadline becomes needed again: cancelled reminder never fired, so it must reschedule.
        _ = await scheduler.sync(siteID: "site-1", forecast: planned, now: now)
        #expect(center.addedRequests.count == 2)
        #expect(center.pendingIDs == ["ev-charge-site-1-car-1"])
    }
}

extension EvCalendarLocationTests {
    @Test("A location saved after switching clears only the original home", arguments: [true, false])
    func switchDuringLocationSave(returnEarly: Bool) async throws {
        let harness = await AutomaticForecastHarness(seedDetected: false)
        await harness.setupAPI.setWriteNext(try SolarSetupFixture.fetch())
        await harness.setupAPI.pauseLocationSave()
        let coordinator = makeCoordinator(harness)
        let scope = try #require(coordinator.solarScope)
        await coordinator.applyEvCalendarForecast(api.forecast)
        let center = SpyNotificationCenter()
        let suite = "pwusage.test.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        coordinator.evChargeNotificationScheduler = EvChargeNotificationScheduler(
            center: center, userDefaults: defaults)
        center.pendingIDs = ["ev-charge-site-a-car-1", "ev-charge-site-b-car-1"]
        let save = Task { await coordinator.saveHomeLocation(location, confirmedSiteID: "site-a") }
        try await eventuallyAsync { await harness.setupAPI.count("saveLocation") == 1 }
        coordinator.selectSite("site-b")
        let other = try #require(coordinator.solarScope)
        if returnEarly {
            coordinator.selectSite("site-a")
            api.failure = URLError(.notConnectedToInternet)
        }
        await harness.setupAPI.resumeLocationSave()
        #expect(await save.value == .cancelled)
        #expect(center.pendingIDs == ["ev-charge-site-b-car-1"])
        #expect(!coordinator.evPlanStore.needsLocationForecast(for: other))
        #expect(coordinator.evPlanStore.needsLocationForecast(for: scope))
        #expect(coordinator.awaitingLocationForecast == returnEarly)
        if returnEarly {
            #expect(coordinator.evForecastRefreshFailed)
            guard case .failed = coordinator.evForecastState else {
                Issue.record("Expected a retryable forecast")
                return
            }
        } else {
            coordinator.selectSite("site-a")
        }
        #expect(coordinator.awaitingLocationForecast)
        #expect(coordinator.evCalendarForecast == nil)
    }

    @Test("A lost location reply hides only the affected plan until verified", arguments: [true, false])
    func lostLocationReply(switchHome: Bool) async throws {
        let harness = await AutomaticForecastHarness(seedDetected: false)
        await harness.setupAPI.pauseLocationSave()
        await harness.setupAPI.failLocationSave(URLError(.networkConnectionLost))
        let coordinator = makeCoordinator(harness)
        let scope = try #require(coordinator.solarScope)
        await coordinator.applyEvCalendarForecast(api.forecast)
        let center = SpyNotificationCenter()
        let suite = "pwusage.test.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        coordinator.evChargeNotificationScheduler = EvChargeNotificationScheduler(
            center: center, userDefaults: defaults)
        center.pendingIDs = ["ev-charge-site-a-car-1", "ev-charge-site-b-car-1"]
        let save = Task { await coordinator.saveHomeLocation(location, confirmedSiteID: "site-a") }
        try await eventuallyAsync { await harness.setupAPI.count("saveLocation") == 1 }
        if switchHome { coordinator.selectSite("site-b") }
        await harness.setupAPI.resumeLocationSave()
        #expect(await save.value == (switchHome ? .cancelled : .failed))
        #expect(center.pendingIDs == ["ev-charge-site-b-car-1"])
        #expect(coordinator.evPlanStore.needsLocationForecast(for: scope))
        #expect(coordinator.evForecastRefreshFailed == !switchHome)
        if switchHome { coordinator.selectSite("site-a") }
        #expect(coordinator.evCalendarForecast == nil)
        #expect(coordinator.awaitingLocationForecast)
        #expect(await coordinator.syncLinkedCalendars())
        #expect(!coordinator.evPlanStore.needsLocationForecast(for: scope))
    }

    @Test("A queued location sync invalidates reminders before another switch")
    func queuedLocationCleanup() async throws {
        let harness = await AutomaticForecastHarness(seedDetected: false)
        await harness.setupAPI.setWriteNext(try SolarSetupFixture.fetch())
        await harness.setupAPI.pauseLocationSave()
        let coordinator = makeCoordinator(harness)
        let scope = try #require(coordinator.solarScope)
        let center = SpyNotificationCenter()
        let suite = "pwusage.test.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        coordinator.evChargeNotificationScheduler = EvChargeNotificationScheduler(
            center: center, userDefaults: defaults)
        let save = Task { await coordinator.saveHomeLocation(location, confirmedSiteID: "site-a") }
        try await eventuallyAsync { await harness.setupAPI.count("saveLocation") == 1 }
        coordinator.selectSite("site-b")
        coordinator.selectSite("site-a")
        center.pendingIDs = ["ev-charge-site-a-car-1", "ev-charge-site-b-car-1"]
        let gate = WriteGate()
        coordinator.locationCalendarSync = Task { await gate.pass() }
        defer { Task { await gate.open() } }
        await harness.setupAPI.resumeLocationSave()
        try await eventually { coordinator.awaitingLocationForecast }
        coordinator.selectSite("site-b")
        await gate.open()
        #expect(await save.value == .cancelled)
        #expect(coordinator.evPlanStore.needsLocationForecast(for: scope))
        try await eventually { center.pendingIDs == ["ev-charge-site-b-car-1"] }
        #expect(api.forcedSyncCount == 0)
    }

    @Test("Launch clears stale reminders before scheduling a replacement", arguments: [true, false])
    func restorePendingReminder(marker: Bool) async throws {
        let coordinator = makeCoordinator(await AutomaticForecastHarness(seedDetected: false))
        let scope = try #require(coordinator.solarScope)
        let center = SpyNotificationCenter()
        let suite = "pwusage.test.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let scheduler = EvChargeNotificationScheduler(center: center, userDefaults: defaults)
        coordinator.evChargeNotificationScheduler = scheduler
        center.pendingIDs = ["ev-charge-site-a-car-1", "ev-charge-site-b-car-1"]
        if marker {
            try coordinator.evPlanStore.markLocationPending(for: scope)
        } else {
            let stale = EvPlanFixtures.forecast(siteID: "site-a", hasStaleTripEstimates: true)
            try coordinator.evPlanStore.save(EvPlanSnapshot(forecast: stale, trips: [], savedAt: Date()), for: scope)
        }
        coordinator.restoreLaunchCache(nil, sessionVerified: false)
        #expect(coordinator.awaitingLocationForecast)
        let fixture = EvChargeNotificationSchedulerTests().makeForecast()
        let forecast = EvPlanFixtures.forecast(
            siteID: "site-a", generatedAt: fixture.generatedAt, vehicles: fixture.vehicles)
        _ = await scheduler.sync(
            siteID: "site-a", forecast: forecast, now: EvPlanFixtures.date("2026-12-07T18:00:00Z"))
        #expect(center.removedIDs.contains("ev-charge-site-a-car-1"))
        #expect(center.pendingIDs.count == 2)
        #expect(center.pendingIDs.contains("ev-charge-site-b-car-1"))
    }

    @Test("A failed move clears only this home’s reminders, including additions in progress", arguments: [true, false])
    func clearOldReminder(hold: Bool) async throws {
        let harness = await AutomaticForecastHarness(seedDetected: false)
        await harness.setupAPI.setWriteNext(try SolarSetupFixture.fetch())
        let coordinator = makeCoordinator(harness)
        let center = SpyNotificationCenter()
        let suite = "pwusage.test.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let scheduler = EvChargeNotificationScheduler(center: center, userDefaults: defaults)
        coordinator.evChargeNotificationScheduler = scheduler
        let now = EvPlanFixtures.date("2026-12-07T18:00:00Z")
        let fixture = EvChargeNotificationSchedulerTests().makeForecast()
        let forecast = EvPlanFixtures.forecast(
            siteID: "site-a", generatedAt: fixture.generatedAt, vehicles: fixture.vehicles)
        center.pendingIDs = ["ev-charge-site-b-car-1"]
        center.holdAdd = hold
        let schedule = Task { await scheduler.sync(siteID: "site-a", forecast: forecast, now: now) }
        if hold {
            try await eventually { center.adding != nil }
        } else {
            _ = await schedule.value
            #expect(center.pendingIDs.count == 2)
        }
        let scope = try #require(coordinator.solarScope)
        let oldRead = try await startPreMoveRead(coordinator, hold: hold)
        let save = Task { await coordinator.saveHomeLocation(location, confirmedSiteID: "site-a") }
        if let oldRead {
            try await eventually { coordinator.awaitingLocationForecast }
            // Cleanup already owns the scheduler. Let a stale response finish
            // without queueing another sync behind the held notification.
            coordinator.evChargeNotificationScheduler = nil
            api.releaseForecast()
            #expect(await oldRead.value == false)
            coordinator.evChargeNotificationScheduler = scheduler
            #expect(coordinator.loadedEvForecast == nil)
            #expect(coordinator.evPlanStore.needsLocationForecast(for: scope))
            api.failure = URLError(.notConnectedToInternet)
            center.holdAdd = false
            center.adding?.resume()
        }
        _ = await schedule.value
        #expect(await save.value == .shared)
        #expect(coordinator.evPlanStore.needsLocationForecast(for: scope))
        #expect(coordinator.loadedEvForecast == nil)
        #expect(center.pendingIDs == ["ev-charge-site-b-car-1"])
        _ = await scheduler.sync(siteID: "site-a", forecast: forecast, now: now)
        #expect(center.pendingIDs.count == 2)
    }

    private func startPreMoveRead(_ coordinator: DashboardCoordinator, hold: Bool) async throws -> Task<Bool, Never>? {
        guard hold else {
            api.failure = URLError(.notConnectedToInternet)
            return nil
        }
        api.holdForecast = true
        let read = Task { await coordinator.refreshEvCalendarForecast() }
        try await eventually { api.forecastIsPending }
        api.holdForecast = false
        return read
    }
}
