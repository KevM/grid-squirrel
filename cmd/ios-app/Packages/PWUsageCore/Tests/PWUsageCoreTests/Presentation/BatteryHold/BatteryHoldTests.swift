import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

@Suite("Battery hold")
struct BatteryHoldTests {
    @Test("Hold controls require current status, fresh charge and a tariff")
    func availability() {
        let now = Date.now
        var state = BatteryHoldState()
        state.confirm(.init(hold: nil, notice: nil), asOf: state.departures, at: now)
        #expect(BatteryHoldPresentation.canStart(state: state, stateOfCharge: 75, hasTariff: true, at: now))
        #expect(BatteryHoldPresentation.canStart(state: state, stateOfCharge: nil, hasTariff: true, at: now) == false)
        #expect(BatteryHoldPresentation.canStart(state: state, stateOfCharge: 75, hasTariff: false, at: now) == false)
        #expect(BatteryHoldPresentation.canStart(state: state, stateOfCharge: 75, hasTariff: true,
                                                 at: now.addingTimeInterval(121)) == false)
        state.pendingCommand = .restore(expectedHoldID: 1)
        #expect(BatteryHoldPresentation.canStart(state: state, stateOfCharge: 75, hasTariff: true, at: now) == false)
    }

    @Test("Automatic and timer holds explain restoration without assuming it happened")
    func restorationCopy() throws {
        let hold = try BatteryHoldFixture.hold()
        #expect(BatteryHoldPresentation.restorationText(hold, timeZone: "UTC", at: hold.createdAt) ==
            "Restores your backup reserve automatically when the job finishes.")
        #expect(BatteryHoldPresentation.safetyText(hold, timeZone: "UTC").contains("eight hours"))
        let timer = try MobileContractDecoder.make().decode(
            BatteryHold.self,
            from: Data(BatteryHoldFixture.holdJSON.replacingOccurrences(of: "\"auto\"", with: "\"timer\"").utf8)
        )
        #expect(BatteryHoldPresentation.restorationText(timer, timeZone: "UTC", at: timer.createdAt)
            .contains("Scheduled"))
        #expect(BatteryHoldPresentation.restorationText(timer, timeZone: "UTC", at: timer.safetyExpiresAt)
            .contains("Waiting"))
    }

    @Test("Manual restore warns that it replaces settings changed in Tesla")
    func manualRestoreWarning() {
        let message = BatteryHoldPresentation.restoreConfirmationText(originalReserve: 20)
        #expect(message.contains("20%"))
        #expect(message.contains("replaces"))
        #expect(message.contains("Tesla"))
        #expect(message.hasPrefix("Turning off Battery Saver"))
    }
    @Test("Monitoring countdown expires honestly and load text uses kW")
    func monitoringCopy() {
        let now = Date(timeIntervalSince1970: 1000)
        let monitoring = BatteryHoldMonitoring(phase: .loadRunning, checkedAt: now,
                                               nextCheckAt: now.addingTimeInterval(480), sampledAt: now,
                                               estimatedLoadW: 9000)
        #expect(BatteryHoldPresentation.monitoringText(monitoring, at: now).contains("9 kW"))
        #expect(BatteryHoldPresentation.loadSummary(monitoring, at: now) == "Detected job: about 9 kW")
        #expect(BatteryHoldPresentation.loadSummary(monitoring, at: now.addingTimeInterval(1300)) == nil)
        let waiting = BatteryHoldMonitoring(phase: .waitingForData, checkedAt: now,
                                            nextCheckAt: now.addingTimeInterval(480), sampledAt: nil,
                                            estimatedLoadW: nil)
        #expect(BatteryHoldPresentation.loadSummary(waiting, at: now) == nil)
        #expect(BatteryHoldPresentation.nextCheckText(monitoring, at: now) == "Checking again in 8 minutes")
        #expect(BatteryHoldPresentation.nextCheckText(monitoring, at: now.addingTimeInterval(481)) ==
            "Waiting for the next check")
        #expect(BatteryHoldPresentation.monitoringText(monitoring, at: now.addingTimeInterval(1300))
            .contains("updated usage data"))
        #expect(BatteryHoldPresentation.monitoringText(monitoring, at: now.addingTimeInterval(1300))
            .hasSuffix("Battery Saver is still on."))
        let watching = BatteryHoldMonitoring(phase: .watching, checkedAt: now,
                                             nextCheckAt: now.addingTimeInterval(480), sampledAt: now,
                                             estimatedLoadW: nil)
        let expectedWaiting = "Waiting for a job to start. " +
            "Battery Saver turns off if none is detected after two checks."
        #expect(BatteryHoldPresentation.monitoringText(watching, at: now) == expectedWaiting)
    }

    @Test("Toolbar reserve is shown only for a currently confirmed active hold")
    func toolbarReserve() throws {
        let hold = try BatteryHoldFixture.hold()
        let now = Date.now
        var state = BatteryHoldState()
        state.confirm(.init(hold: hold, notice: nil), asOf: state.departures, at: now)
        #expect(BatteryHoldPresentation.toolbarReserve(state: state, at: now) == "80%")
        #expect(BatteryHoldPresentation.toolbarReserve(state: state, at: now.addingTimeInterval(121)) == nil)
        state.response = .init(hold: nil, notice: nil)
        #expect(BatteryHoldPresentation.toolbarReserve(state: state, at: now) == nil)
    }
}
