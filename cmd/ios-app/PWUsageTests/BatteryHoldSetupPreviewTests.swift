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

    @MainActor
    @Test("Restoring starts a fresh setup lookup only after the status read finishes")
    func restoreReserveLookup() async throws {
        let api = BatteryHoldAPISpy()
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil)
        let hold = try BatteryHoldFixture.hold()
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
