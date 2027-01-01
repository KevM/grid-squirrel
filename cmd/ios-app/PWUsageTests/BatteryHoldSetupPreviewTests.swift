import Foundation
@testable import PWUsage
import PWUsageCore
import SwiftUI
import Testing
import UIKit

@Suite("Battery Saver setup preview")
struct BatteryHoldSetupPreviewTests {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)

    #if DEBUG
        @MainActor
        @Test("Idle and active Battery Saver stay compact across a status refresh on portrait iPhone")
        func batterySaverSheetHeight() async throws {
            for mode in [BatteryHoldPreviewAPI.Mode.idle, .monitoring, .active] {
                try await checkSheetHeight(mode)
            }
        }

        @MainActor
        private func checkSheetHeight(_ mode: BatteryHoldPreviewAPI.Mode) async throws {
            let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
            let window = UIWindow(windowScene: scene)
            guard UIDevice.current.userInterfaceIdiom == .phone, window.bounds.height > 750 else { return }
            let coordinator = DashboardCoordinator(
                siteID: "preview-home", api: BatteryHoldPreviewAPI(mode: mode), timerInterval: nil)
            await coordinator.refreshAll(trigger: .userGesture)
            await coordinator.batteryHoldModel.refresh()
            #expect(coordinator.batteryHold.response != nil)
            #expect((coordinator.batteryHold.response?.hold != nil) == (mode != .idle))
            let site = MobileSite(id: "preview-home", name: "Sample home", utility: "Demo utility")
            let host = UIHostingController(rootView: Color.clear.sheet(isPresented: .constant(true)) {
                BatteryHoldSheet(coordinator: coordinator, site: site)
                    .environment(\.dynamicTypeSize, .xxLarge)
            })
            window.rootViewController = host
            window.isHidden = false
            defer {
                host.dismiss(animated: false)
                window.isHidden = true
                window.rootViewController = nil
            }
            for _ in 0 ..< 100 {
                if let sheet = host.presentedViewController, !sheet.isBeingPresented,
                   sheet.view.bounds.height > 0 { break }
                try await Task.sleep(for: .milliseconds(30))
            }
            let sheet = try #require(host.presentedViewController)
            let initial = sheet.view.bounds.height
            #expect(initial > 400 && initial < window.bounds.height - 100)
            for polling in [true, false] {
                coordinator.batteryHoldModel.state.isRefreshing = polling
                try await Task.sleep(for: .milliseconds(100))
                #expect(sheet.view.bounds.height == initial)
            }
            if mode == .idle {
                let choice = BatteryHoldChoice(mode: .auto, durationHours: 4, reserveChoice: nil)
                await coordinator.batteryHoldModel.send(.park(choice))
                #expect(coordinator.batteryHold.response?.hold?.originalReserve == 20)
                try await Task.sleep(for: .milliseconds(400))
                #expect(host.presentedViewController === sheet)
                #expect(sheet.view.bounds.height == initial)
                let id = try #require(coordinator.batteryHold.response?.hold?.id)
                await coordinator.batteryHoldModel.send(.restore(expectedHoldID: id))
                #expect(coordinator.batteryHold.response?.hold == nil)
                try await Task.sleep(for: .milliseconds(400))
                #expect(host.presentedViewController === sheet)
                #expect(sheet.view.bounds.height == initial)
            }
        }
    #endif

    @MainActor
    @Test("Wide Battery Saver rows put controls beside readings unless text needs the width")
    func readingAndControlLayout() throws {
        func height(_ width: CGFloat, _ size: DynamicTypeSize) throws -> CGFloat {
            let arrangement = BatterySaverArrangement(width: width, textSize: size)
            let renderer = ImageRenderer(content: arrangement.layout {
                Color.green.frame(height: 180)
                Color.blue.frame(height: 220)
            })
            renderer.proposedSize = ProposedViewSize(width: width, height: nil)
            return try #require(renderer.uiImage?.size.height)
        }
        #expect(try height(360, .large) == 412)
        #expect(try height(708, .large) == 220)
        #expect(try height(708, .accessibility1) == 412)
    }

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

    @MainActor
    @Test("Timer choices keep the setup controls at the same height")
    func timerLayout() throws {
        let charge = try #require(BatteryHoldCharge(49, takenAt: now, now: now))
        let preview = BatteryHoldSetupPreview(charge: charge, requiresChoice: false, selection: 100)
        func height(_ duration: BatterySaverDuration) throws -> CGFloat {
            let view = BatteryHoldSetupSection(
                preview: preview, progressTitle: nil, hasTariff: true, canConfigure: true,
                onStart: { _ in }, duration: .constant(duration), reserve: .constant(100))
                .environment(\.dynamicTypeSize, .xxLarge)
            let renderer = ImageRenderer(content: view)
            renderer.proposedSize = ProposedViewSize(width: 320, height: nil)
            return try #require(renderer.uiImage?.size.height)
        }
        let initial = try height(.automatic)
        for hours in [1, 4, 24] {
            let timerHeight = try height(.timer(hours))
            #expect(timerHeight == initial)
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
        typealias Reserve = BatteryHoldReserveSummary.Reserve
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

    @MainActor
    @Test("Narrow summaries grow vertically for accessibility text")
    func narrowSummary() throws {
        let charge = try #require(BatteryHoldCharge(67, takenAt: now, now: now))
        let proposal = BatteryHoldSetupPreview(charge: charge, requiresChoice: false, selection: 100)
        for preview in [proposal, nil] {
            func size(_ type: DynamicTypeSize) throws -> CGSize {
                let renderer = ImageRenderer(content: BatteryHoldReserveSummary(
                    charge: preview?.charge, target: preview?.target,
                    reserve: .setup(preview == nil ? .unavailable : .stale(20)), elevatedUsageKW: 7.2,
                    chargeHistory: PowerSparkline(kilowatts: [1, 2, 1]), now: now)
                    .environment(\.dynamicTypeSize, type))
                renderer.proposedSize = ProposedViewSize(width: 240, height: nil)
                return try #require(renderer.uiImage?.size)
            }
            let standard = try size(.large)
            let large = try size(.accessibility3)
            #expect(large.width <= 240)
            #expect(large.height > standard.height)
        }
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

    @MainActor
    @Test("Restoring starts a fresh setup lookup only after the status read finishes")
    func restoreReserveLookup() async throws {
        let api = BatteryHoldAPISpy()
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil)
        let hold = try MobileContractDecoder.make().decode(BatteryHold.self, from: Data(BatteryHoldTests.holdJSON.utf8))
        api.response = .init(hold: hold, notice: nil)
        await coordinator.batteryHoldModel.refresh()
        #expect(!coordinator.batteryHold.canReadSetupReserve)

        api.response = .init(hold: nil, notice: nil)
        api.pauseRead = true
        let restore = Task { await coordinator.batteryHoldModel.send(.restore(expectedHoldID: 1)) }
        await api.waitForCommand()
        #expect(coordinator.batteryHold.response?.hold == nil)
        #expect(!coordinator.batteryHold.canReadSetupReserve)
        api.pauseRead = false
        api.resume()
        await restore.value

        #expect(coordinator.batteryHold.canReadSetupReserve)
        let reading = await coordinator.batteryHoldModel.readSetupReserve(siteID: "site-1")
        #expect(reading?.reserve == 20)
        #expect(api.reserveReads == 1)
    }

    @MainActor
    @Test("Status refresh never reads Tesla and a failed preview leaves commands alone")
    func onDemand() async {
        let api = BatteryHoldAPISpy()
        let coordinator = DashboardCoordinator(siteID: "home", api: api, timerInterval: nil)
        await coordinator.batteryHoldModel.refresh()
        #expect(api.reserveReads == 0)
        let reading = await coordinator.batteryHoldModel.readSetupReserve(siteID: "home")
        #expect(reading?.reserve == 20)
        await coordinator.batteryHoldModel.refresh()
        #expect(api.reserveReads == 1)
        api.error = URLError(.notConnectedToInternet)
        let offline = await coordinator.batteryHoldModel.readSetupReserve(siteID: "home")
        #expect(offline?.reserve == nil)
        #expect(coordinator.batteryHold.isCurrent)
        #expect(api.commands.isEmpty)
    }

    @MainActor
    @Test("Late lookups are discarded after sign-out or changing homes", arguments: [false, true])
    func lateReserve(signOut: Bool) async {
        let api = BatteryHoldAPISpy()
        let coordinator = DashboardCoordinator(siteID: "home", api: api, timerInterval: nil)
        await coordinator.batteryHoldModel.refresh()
        api.pauseRead = true
        let pending = Task { await coordinator.batteryHoldModel.readSetupReserve(siteID: "home") }
        await api.waitForCommand()
        if signOut { coordinator.authenticationInvalidated() } else { coordinator.selectSite("other") }
        api.resume()
        let result = await pending.value
        #expect(result?.reserve == nil)
    }
}
