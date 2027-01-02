import Foundation
import Observation
import PWUsageCore

/// Each open sheet owns its draft and optional Tesla reading. The dashboard continues
/// to own confirmed status and command execution across presentations.
@MainActor
@Observable
final class BatterySaverSheetModel {
    var duration: BatterySaverDuration = .automatic
    var reserveChoice = 100
    var showingDetails = false
    var showingRefreshNotice = false
    private(set) var reserve = SetupReserveCache()
    private(set) var lookupID = UUID()

    func holdChanged() {
        duration = .automatic
        reserveChoice = 100
        showingDetails = false
        reserve = SetupReserveCache()
        lookupID = UUID()
    }

    /// Check the snapshot at tap time and the live session when the task runs.
    /// A tap during a refresh must never queue a command behind that refresh.
    func send(_ command: BatteryHoldCommand, tapped: BatterySaverScreen, model: BatteryHoldModel) async {
        guard tapped.selected == tapped.site, model.screen(for: tapped.site).accepts(tapped.target) else { return }
        guard !tapped.state.isRefreshing else {
            showingRefreshNotice = true
            return
        }
        await model.send(command) { showingRefreshNotice = true }
    }

    /// Keep a reading during temporary inactivity or submission, but drop it when
    /// leaving setup or losing access. Never publish an older pull-to-refresh result.
    func pollReserve(
        _ request: BatterySaverScreen.Lookup?, model: BatteryHoldModel,
        site: String, active: () -> Bool,
        wait: () async throws -> Void = { try await Task.sleep(for: .seconds(90)) }
    ) async {
        guard !Task.isCancelled else { return }
        guard let request else {
            let current = model.screen(for: site)
            if !current.showingSetup || !current.canReadReserve { reserve = SetupReserveCache() }
            return
        }
        func isCurrent() -> Bool {
            !Task.isCancelled && model.screen(for: site).lookup(active: active(), id: lookupID) == request
        }
        while isCurrent() {
            let result = await model.readSetupReserve(siteID: request.site)
            guard isCurrent() else { return }
            reserve.record(result, generation: request.generation)
            do { try await wait() } catch { return }
        }
    }

    func refresh(
        model: BatteryHoldModel, site: String,
        verify: () async -> Bool, refreshHome: () async -> Void, renewReserve: Bool
    ) async {
        let initial = model.screen(for: site)
        guard !Task.isCancelled, initial.selected == site, await verify(), !Task.isCancelled else { return }
        let verified = model.screen(for: site)
        guard verified.selected == site else { return }
        await refreshHome()
        let current = model.screen(for: site)
        guard !Task.isCancelled, current.selected == site,
              current.generation == verified.generation else { return }
        await model.refresh()
        let final = model.screen(for: site)
        if renewReserve, !Task.isCancelled, initial.showingSetup, final.showingSetup,
           final.selected == site, final.generation == verified.generation {
            lookupID = UUID()
        }
    }
}
