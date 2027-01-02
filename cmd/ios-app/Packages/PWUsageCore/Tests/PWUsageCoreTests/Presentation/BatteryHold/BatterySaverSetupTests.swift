import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

struct BatterySaverSetupTests {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)

    @Test("Duration menu preserves each timer and the selected reserve")
    func timerChoices() {
        #expect(BatterySaverDuration.automatic.choice(reserve: nil).mode == .auto)
        for hours in 1 ... 24 {
            let choice = BatterySaverDuration.timer(hours).choice(reserve: 80)
            #expect(choice.isValid)
            #expect(choice.mode == .timer)
            #expect(choice.durationHours == hours)
            #expect(choice.reserveChoice == 80)
        }
    }

    @Test("Progress follows the command even as the confirmed hold changes")
    func commandProgress() {
        let choice = BatteryHoldChoice(mode: .auto, durationHours: 4, reserveChoice: nil)
        #expect(BatteryHoldPresentation.progressTitle(for: .park(choice)) == "Turning On Battery Saver")
        #expect(BatteryHoldPresentation.progressTitle(for: .restore(expectedHoldID: 1)) == "Turning Off Battery Saver")
        #expect(BatteryHoldPresentation.progressTitle(for: .dismiss) == nil)
        #expect(BatteryHoldPresentation.progressTitle(for: nil) == nil)
    }

    @Test("The reserve in effect comes first, including after restoration")
    func reserveOrder() {
        typealias Reserve = BatteryReserveSummary
        #expect(Reserve.setup(.current(20)).rows == [.backup, .temporary])
        #expect(Reserve.original(20).rows == [.temporary, .backup])
        #expect(Reserve.setup(.checking).rows == [.backup, .temporary])
    }

    @Test("Automatic proposals can match charge without sending an explicit choice",
          arguments: [(67.0, 67), (67.9, 67), (83, 80), (95, 100), (100, 100)])
    func automatic(percent: Double, target: Int) throws {
        let charge = try #require(BatteryHoldCharge(percent, takenAt: now, now: now))
        let preview = try #require(BatteryHoldSetupPreview(charge: charge, requiresChoice: false, selection: 100))
        #expect(preview.charge.percent == percent)
        #expect(preview.target == target)
        #expect(preview.reserveChoice == nil)
    }

    @Test("Gauge and command follow both local and server-requested choices", arguments: [80, 100])
    func selection(_ selection: Int) throws {
        for percent in [90.0, 74.0] {
            let charge = try #require(BatteryHoldCharge(percent, takenAt: now, now: now))
            let preview = try #require(BatteryHoldSetupPreview(
                charge: charge, requiresChoice: percent == 74, selection: selection))
            #expect(preview.target == selection)
            #expect(preview.reserveChoice == selection)
        }
    }

    @Test("Missing, invalid, future and expired charge never enter the preview")
    func unavailable() {
        let expired = now.addingTimeInterval(-MobileLivePowerResponse.stateOfChargeMaximumAge - 1)
        #expect(BatteryHoldCharge(67, takenAt: expired, now: now) == nil)
        #expect(BatteryHoldCharge(67, takenAt: now.addingTimeInterval(1), now: now) == nil)
        #expect(BatteryHoldCharge(67, takenAt: nil, now: now) == nil)
        #expect(BatteryHoldCharge(nil, takenAt: now, now: now) == nil)
        #expect(BatteryHoldCharge(101, takenAt: now, now: now) == nil)
    }

    @Test("Background checks keep valid setup visible while commands remain blocked")
    func backgroundRefresh() {
        var state = BatteryHoldState()
        state.isRefreshing = true
        #expect(BatteryHoldPresentation.showsProgress(state))
        state.confirm(.init(hold: nil, notice: nil), asOf: state.departures, at: now)
        #expect(!BatteryHoldPresentation.showsProgress(state))
        #expect(BatteryHoldPresentation.canConfigure(state: state, stateOfCharge: 50, hasTariff: true, at: now))
        #expect(!BatteryHoldPresentation.canStart(state: state, stateOfCharge: 50, hasTariff: true, at: now))
        state.isCurrent = false
        #expect(!BatteryHoldPresentation.canConfigure(state: state, stateOfCharge: 50, hasTariff: true, at: now))
        state.isRefreshing = false
        state.pendingCommand = .restore(expectedHoldID: 1)
        #expect(!BatteryHoldPresentation.showsProgress(state))
        #expect(!BatteryHoldPresentation.canControl(state: state, at: now))
    }

    @Test("Usage compares fresh live power with quiet completed slots only")
    func usageHint() {
        func rise(_ watts: Double, age: Double = 0, samples: [Float?] = [50, 55, 60, 0]) -> Double? {
            let sample = now.addingTimeInterval(-age)
            let day = EnergyFlowDay(day: "today", dayStart: sample.addingTimeInterval(-900),
                                    solarWh: [], loadWh: samples, gridWh: [], batteryWh: [], batterySoc: [])
            return BatteryHoldPresentation.elevatedUsageKW(day: day, liveWatts: watts, sampledAt: sample, now: now)
        }
        #expect(rise(7800) == 7.2)
        #expect(rise(1600) == 1)
        #expect(rise(1599) == nil)
        #expect(rise(7800, age: 301) == nil)
        #expect(rise(7800, age: -1) == nil)
        #expect(rise(7800, samples: [50, nil, 50]) == nil)
        #expect(rise(.infinity) == nil)
    }

    @Test("Setup preserves only the same home and session’s reserve across expiry and failures")
    func reserveDisplay() {
        var cache = SetupReserveCache()
        func status(_ seconds: Double, current: Bool = true) -> SetupReserveCache.Status {
            cache.status(site: "home", generation: 1, at: now.addingTimeInterval(seconds), statusCurrent: current)
        }
        #expect(status(0) == .checking)
        cache.record(nil, generation: 1)
        #expect(status(0) == .unavailable)
        cache.record(.init(siteID: "home", reserve: 20, checkedAt: now), generation: 1)
        #expect(status(119) == .current(20))
        #expect(status(120) == .stale(20))
        #expect(status(60, current: false) == .stale(20))
        cache.record(nil, generation: 1)
        #expect(status(90) == .stale(20))
        cache.record(.init(siteID: "home", reserve: 30, checkedAt: now.addingTimeInterval(100)), generation: 1)
        #expect(status(121) == .current(30))
        #expect(cache.status(site: "other", generation: 1, at: now, statusCurrent: true) == .unavailable)
        #expect(cache.status(site: "home", generation: 2, at: now, statusCurrent: true) == .checking)
        cache.record(nil, generation: 2)
        #expect(cache.status(site: "home", generation: 2, at: now, statusCurrent: true) == .unavailable)
    }

    @Test("A reserve needs valid bounds, matching home and a recent lookup")
    func reserveContract() throws {
        let json = #"{"siteID":"home","reserve":20,"checkedAt":"2026-12-22T12:00:00.000Z"}"#
        let reading = try MobileContractDecoder.make().decode(BatteryReserveReading.self, from: Data(json.utf8))
        let date = reading.checkedAt
        #expect(reading.currentReserve(for: "home", at: date) == 20)
        #expect(reading.currentReserve(for: "other", at: date) == nil)
        #expect(reading.currentReserve(for: "home", at: date.addingTimeInterval(-1)) == nil)
        #expect(reading.currentReserve(for: "home", at: date.addingTimeInterval(120)) == nil)
        for percent in [-1, 0, 100, 101] {
            let sample = BatteryReserveReading(siteID: "home", reserve: percent, checkedAt: date)
            #expect(sample.currentReserve(for: "home", at: date) == ([0, 100].contains(percent) ? percent : nil))
        }
    }
}
