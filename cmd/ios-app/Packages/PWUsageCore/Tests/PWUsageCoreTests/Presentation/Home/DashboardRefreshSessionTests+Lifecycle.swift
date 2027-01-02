import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

extension DashboardRefreshSessionTests {
    private static func billResponse(siteID: String) throws -> MobileBillResponse {
        let json = #"""
        {"version":1,
         "site":{"id":"\#(siteID)","name":"Home","timezone":"UTC"},
         "currentBill":{"estimatedCost":42,"currency":"USD",
                        "cycleStart":"2026-09-01T00:00:00Z","cycleEnd":"2026-10-01T00:00:00Z",
                        "periods":[]},
         "sources":{"calculatedAt":"2026-09-23T12:00:00Z","energyDataThrough":null}}
        """#
        return try MobileContractDecoder.make().decode(MobileBillResponse.self, from: Data(json.utf8))
    }

    private func dashboard() throws -> Session {
        let model = Session()
        model.timerInterval = nil
        let date = model.now()
        model.today.restore(SiteTodayState(timeZone: .gmt, localDate: "1970-01-01", status: .current,
                                           day: nil, etag: nil, checkedAt: date), savedAt: date)
        model.bill.restore(try Self.billResponse(siteID: "home"), savedAt: date)
        return model
    }

    @Test("A brief interruption keeps readings the person was just looking at, however old their fetch")
    func briefInterruptionKeepsReadings() throws {
        let model = try dashboard()
        model.now = { Date(timeIntervalSince1970: 1200) }
        model.scenePhaseChanged(isActive: false)
        model.scenePhaseChanged(isActive: true)
        #expect(model.today.freshReadingWait == nil)
        #expect(model.bill.freshReadingWait == nil)
    }

    @Test("A brief interruption keeps holding readings that were never shown")
    func briefInterruptionKeepsHolds() throws {
        let model = try dashboard()
        model.scenePhaseChanged(isActive: false)
        model.now = { Date(timeIntervalSince1970: 1200) }
        model.scenePhaseChanged(isActive: true)
        model.markWaitFailed(.today)
        model.markWaitFailed(.bill)
        #expect(model.bill.freshReadingWait?.hasFailed == true)
        model.scenePhaseChanged(isActive: false)
        model.scenePhaseChanged(isActive: true)
        #expect(model.todayAwaitsFetch)
        #expect(model.billAwaitsFetch)
    }

    @Test("A glance away keeps a loading card's start time")
    func briefInterruptionKeepsWaitStart() {
        let model = Session()
        model.timerInterval = nil
        model.isForeground = false
        let start = model.now()
        model.scenePhaseChanged(isActive: true)
        model.now = { Date(timeIntervalSince1970: 60) }
        model.scenePhaseChanged(isActive: false)
        model.scenePhaseChanged(isActive: true)
        #expect(model.today.freshReadingWait?.since == start)
    }

    @Test("Only the first background transition records the last visible instant")
    func foregroundAfterGapHoldsReadings() throws {
        let model = try dashboard()
        model.scenePhaseChanged(isActive: false)
        model.now = { Date(timeIntervalSince1970: 1200) }
        model.scenePhaseChanged(isActive: false)
        model.scenePhaseChanged(isActive: true)
        #expect(model.today.freshReadingWait?.since == model.now())
        #expect(model.bill.freshReadingWait?.since == model.now())
    }

    @Test("A failed site check stops polling once and settles missing readings on each home")
    func suspendedHome() {
        let model = Session()
        model.startTimer()
        model.launchSiteCheckFailed()
        model.reapplyLaunchSiteCheckFailure()
        #expect(model.events == ["suspend", "cancel", "offline", "offline"])
        #expect(!model.pollingTimerIsActive)
        #expect(!model.isForeground)
        #expect(model.refreshSettled)
        #expect(model.bill.isUnavailable)
        #expect(model.siteGeneration == 1)
        model.authenticationRestored()
        #expect(!model.bill.isUnavailable)
        #expect(!model.isForeground)
        #expect(model.events.suffix(3) == ["widget", "resume", "planning"])
    }

    @Test("Restoring active access rechecks stale readings and starts analysis without reminder sync")
    func restoreActiveHome() async throws {
        let model = try dashboard()
        model.sceneIsActive = true
        model.usesServerAnalysis = true
        model.launchSiteCheckFailed()
        model.now = { Date(timeIntervalSince1970: 1200) }
        model.leftForegroundAt = model.now()
        model.authenticationRestored()
        #expect(model.todayAwaitsFetch && model.billAwaitsFetch)
        try await eventually { model.refreshSettled && model.events.contains("analysis") }
        #expect(!model.events.contains("reminders"))
        #expect(model.events.filter { $0 == "power" }.count == 1)
    }

    @Test("Repeated activation schedules one visible power raise and one reminder sync")
    func repeatedActivation() async throws {
        let model = try dashboard()
        model.isForeground = false
        model.livePowerIsVisible = true
        model.scenePhaseChanged(isActive: true)
        model.scenePhaseChanged(isActive: true)
        try await eventually { model.refreshSettled && model.events.contains("reminders") }
        #expect(model.events.filter { $0 == "forced" }.count == 1)
        #expect(model.events.filter { $0 == "reminders" }.count == 1)
    }

    @Test("Sign-out blocks both activation and offline recovery")
    func signedOut() {
        let model = Session()
        model.isForeground = false
        model.requiresSignIn = true
        model.scenePhaseChanged(isActive: true)
        model.launchSiteCheckFailed()
        #expect(model.events.isEmpty)
        #expect(!model.isForeground)
        #expect(!model.pollingTimerIsActive)
        #expect(!model.launchSiteCheckHasFailed)
    }
}
