import PWUsageCore
import SwiftUI

struct BatteryHoldSheet: View {
    @ObservedObject var coordinator: DashboardCoordinator
    let site: MobileSite
    @Environment(\.verifyHomeRefresh) var verifyHomeRefresh
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.reconnectTesla) private var reconnectTesla
    @Environment(BatteryHoldActivityCoordinator.self) private var liveActivities: BatteryHoldActivityCoordinator?

    @State private var rowWidth: CGFloat = 0
    @State private var showingRefreshNotice = false
    @State private var expanded = false
    @State private var showingDetails = false
    @State private var reserveChoice = 100
    @State private var duration: BatterySaverDuration = .automatic
    @State private var reserve = SetupReserveCache()
    @State private var lookupID = UUID()

    private var showingSetup: Bool {
        coordinator.batteryHold.response != nil && coordinator.batteryHold.response?.hold == nil
    }

    private struct Lookup: Equatable {
        let generation: Int
        let request: UUID
    }

    private var lookup: Lookup? {
        // Restore publishes idle setup before reconciliation finishes. Start polling only once it settles.
        guard coordinator.batteryHold.canReadSetupReserve, scenePhase == .active, coordinator.canRequestAccountData,
              !coordinator.requiresTeslaReconnect, coordinator.selectedSiteID == site.id else { return nil }
        return Lookup(generation: coordinator.siteGeneration, request: lookupID)
    }

    private var preferredSize: PresentationDetent {
        let state = coordinator.batteryHold
        guard !dynamicTypeSize.isAccessibilitySize, state.response?.notice == nil,
              state.failure == nil else { return .large }
        return .height(dynamicTypeSize > .xLarge ? 600 : 520)
    }

    private var selectedSize: Binding<PresentationDetent> {
        Binding(get: { expanded ? .large : preferredSize }, set: { size in
            if preferredSize != .large { expanded = size == .large }
        })
    }

    var body: some View {
        NavigationStack {
            TimelineView(.periodic(from: .now, by: 30)) { _ in
                Form {
                    // Evaluate freshness when the rows read the snapshot, not at the previous tick.
                    let now = Date.now
                    if let response = coordinator.batteryHold.response {
                        if let notice = response.notice {
                            BatteryHoldNoticeSection(
                                notice: notice, canDismiss: canControl(at: now),
                                onDismiss: dismissNotice)
                        }
                        if coordinator.batteryHold.awaitingInterruptedCommand {
                            Section {
                                ProgressView("Waiting for Battery Saver to respond…")
                            }
                        } else if !BatteryHoldPresentation.showsProgress(coordinator.batteryHold),
                                  !coordinator.batteryHold.isSubmitting,
                                  !coordinator.batteryHold.statusIsCurrent(at: now) {
                            Section {
                                Label("Showing last confirmed status", systemImage: "clock.badge.exclamationmark")
                                    .foregroundStyle(.secondary)
                                Text("Current status is needed before changing Battery Saver. Try again to update it.")
                            }
                        }
                        if response.hold != nil || BatteryHoldPresentation.showsSetup(coordinator.batteryHold) {
                            saverContent(response, at: now)
                        }
                    } else if !coordinator.batteryHold.isRefreshing {
                        ContentUnavailableView("Battery Saver Unavailable", systemImage: "battery.0percent",
                                               description: Text("Refresh to load the current Battery Saver status."))
                    }
                    if BatteryHoldPresentation.showsProgress(coordinator.batteryHold) {
                        Section {
                            ProgressView("Loading Battery Saver…")
                        }
                    }
                    if let failure = coordinator.batteryHold.failure {
                        Section {
                            Text(failure.message).foregroundStyle(.secondary)
                            if failure == .needsReauthentication {
                                Button(
                                    "Reconnect Tesla Account",
                                    systemImage: "person.crop.circle.badge.checkmark", action: reconnect)
                                    .disabled(reconnectTesla == nil || coordinator.batteryHold.isBusy)
                            }
                        }
                    }
                    if needsRetry(at: now) {
                        Section {
                            Button("Try Again", systemImage: "arrow.clockwise", action: refresh)
                                .disabled(coordinator.batteryHold.isBusy)
                        }
                    }
                }
            }
            .navigationTitle("Battery Saver")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark", action: close)
                        .labelStyle(.iconOnly)
                        .disabled(coordinator.batteryHold.isSubmitting)
                }
                if coordinator.batteryHold.response?.hold != nil {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("Battery Saver Details", systemImage: "info.circle") { showingDetails = true }
                            .labelStyle(.iconOnly)
                    }
                }
            }
            .navigationDestination(isPresented: $showingDetails) {
                if let hold = coordinator.batteryHold.response?.hold {
                    TimelineView(.periodic(from: .now, by: 30)) { _ in
                        let now = Date.now
                        BatteryHoldDetails(hold: hold, timeZone: timeZone, now: now,
                                           current: coordinator.batteryHold.statusIsCurrent(at: now),
                                           liveActivity: liveActivities?.offer(forHoldID: hold.id))
                    }
                }
            }
            .refreshable {
                let wasShowingSetup = showingSetup
                await refreshData(verify: verifyHomeRefresh)
                if wasShowingSetup && showingSetup { lookupID = UUID() }
            }
        }
        .alert("Battery Saver was checking its status", isPresented: $showingRefreshNotice) {
            Button("OK", role: .cancel) { }
        } message: {
            Text("No change was sent. Try again when the status check finishes.")
        }
        .task(id: lookup) { [lookup] in await refreshReserve(lookup) }
        .task(id: scenePhase) { await refreshWhileActive() }
        .onChange(of: coordinator.batteryHold.response?.hold?.id) { _, _ in
            duration = .automatic
            reserveChoice = 100
            showingDetails = false
        }
        .onChange(of: coordinator.selectedSiteID) { _, _ in dismiss() }
        .presentationDetents([preferredSize, .large], selection: selectedSize)
        .presentationDragIndicator(.visible)
        .interactiveDismissDisabled(coordinator.batteryHold.isSubmitting)
    }

    private func elevatedUsageKW(at now: Date) -> Double? {
        guard coordinator.canRequestAccountData, !coordinator.requiresTeslaReconnect,
              coordinator.selectedSiteID == site.id, !coordinator.livePowerIsUnavailable,
              let power = coordinator.power.response, power.siteID == site.id,
              let day = coordinator.todayFlowDay, !coordinator.todayFlowDayIsFromEarlierDay else { return nil }
        return BatteryHoldPresentation.elevatedUsageKW(
            day: day, liveWatts: power.live.loadPower, sampledAt: power.sources.liveStatusAt, now: now)
    }

    private func siteHeader(active: Bool) -> some View {
        HStack {
            Text("\(site.name) Powerwall")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.secondary)
            Spacer()
            if active {
                Label("On", systemImage: "checkmark.circle.fill")
                    .font(.subheadline.bold())
                    .foregroundStyle(Color.emphasis)
                    .accessibilityLabel("Battery Saver on")
            }
        }
    }

    private func saverContent(_ response: BatteryHoldResponse, at now: Date) -> some View {
        let charge = coordinator.batteryHoldCharge(at: now)
        let progressTitle = BatteryHoldPresentation.progressTitle(for: coordinator.batteryHold.pendingCommand)
        let preview = charge.flatMap {
            BatteryHoldSetupPreview(charge: $0, requiresChoice: coordinator.batteryHold.requiresReserveChoice,
                                    selection: reserveChoice)
        }
        let arrangement = BatterySaverArrangement(width: rowWidth, textSize: dynamicTypeSize)
        return arrangement.layout {
            VStack(alignment: .leading, spacing: 12) {
                siteHeader(active: response.hold != nil && coordinator.batteryHold.statusIsCurrent(at: now))
                BatteryHoldReserveSummary(
                    charge: charge, target: response.hold?.targetReserve ?? preview?.target,
                    reserve: response.hold.map { .original($0.originalReserve) } ?? .setup(reserveStatus(at: now)),
                    elevatedUsageKW: response.hold == nil ? elevatedUsageKW(at: now) : nil,
                    chargeHistory: chargeHistory(charge), now: now
                )
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if let hold = response.hold {
                BatteryHoldActiveSection(
                    showsDivider: !arrangement.split, hold: hold, timeZone: timeZone, now: now,
                    progressTitle: progressTitle,
                    restoreAvailable: BatteryHoldPresentation.controlsAvailable(
                        state: coordinator.batteryHold, at: now),
                    onRestore: { send(.restore(expectedHoldID: hold.id)) },
                    liveActivity: liveActivities?.offer(forHoldID: hold.id),
                    // Only confirmed status is shown as current; starting a display never changes the hold.
                    canShowLiveActivity: BatteryHoldPresentation.isConfirmed(coordinator.batteryHold, at: now),
                    onShowLiveActivity: { showLiveActivity(hold) }
                )
                .id(hold.id)
            } else {
                BatteryHoldSetupSection(
                    preview: preview,
                    progressTitle: progressTitle, hasTariff: hasTariff,
                    canConfigure: BatteryHoldPresentation.canConfigure(
                        state: coordinator.batteryHold,
                        stateOfCharge: charge?.percent,
                        hasTariff: hasTariff, at: now
                    ),
                    onStart: start, duration: $duration, reserve: $reserveChoice
                )
            }
        }
        .frame(maxWidth: arrangement.split ? 800 : 460)
        .frame(maxWidth: .infinity)
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { rowWidth = $0 }
        .listRowInsets(EdgeInsets(top: 8, leading: 4, bottom: 12, trailing: 4))
        .listRowBackground(Color.clear)
        .listRowSeparator(.hidden)
    }

    private func chargeHistory(_ charge: BatteryHoldCharge?) -> PowerSparkline? {
        guard coordinator.canRequestAccountData, coordinator.selectedSiteID == site.id,
              let charge, let day = coordinator.todayFlowDay, !coordinator.todayFlowDayIsFromEarlierDay
        else { return nil }
        return PowerSparklines.batteryCharge(day: day, currentCharge: charge.percent, currentChargeAt: charge.takenAt)
    }

    private func reserveStatus(at date: Date) -> SetupReserveCache.Status {
        guard coordinator.canRequestAccountData, !coordinator.requiresTeslaReconnect,
              coordinator.selectedSiteID == site.id else { return .unavailable }
        return reserve.status(site: site.id, generation: coordinator.siteGeneration, at: date,
                              statusCurrent: coordinator.batteryHold.statusIsCurrent(at: date))
    }

    private func refreshReserve(_ request: Lookup?) async {
        guard let request else {
            if !showingSetup || !coordinator.canRequestAccountData || coordinator.requiresTeslaReconnect {
                reserve = SetupReserveCache()
            }
            return
        }
        while !Task.isCancelled, lookup == request {
            let result = await coordinator.readSetupReserve(siteID: site.id)
            guard !Task.isCancelled, lookup == request else { return }
            reserve.record(result, generation: request.generation)
            do { try await Task.sleep(for: .seconds(90)) } catch { return }
        }
    }

    private func needsRetry(at now: Date) -> Bool {
        BatteryHoldPresentation.needsRetry(
            coordinator.batteryHold, charge: coordinator.batteryHoldStateOfCharge(at: now), at: now
        )
    }

    private var hasTariff: Bool {
        if let hasTariff = coordinator.bill.response?.loadTiming?.hasTariff {
            return hasTariff
        }
        let label = coordinator.loadTimingProjection(at: .now).activeTariff
        return DashboardPresentation.hasActiveTariff(label: label)
    }

    private var timeZone: String {
        coordinator.today.response?.timeZone.identifier ?? coordinator.bill.response?.site.timezone
            ?? TimeZone.current.identifier
    }

    private func canControl(at now: Date) -> Bool {
        BatteryHoldPresentation.canControl(state: coordinator.batteryHold, at: now)
    }

    private func close() { dismiss() }
    private func start(_ choice: BatteryHoldChoice) { send(.park(choice)) }
    private func dismissNotice() { send(.dismiss) }

    private func showLiveActivity(_ hold: BatteryHold) {
        guard coordinator.selectedSiteID == site.id, coordinator.batteryHold.response?.hold?.id == hold.id,
              BatteryHoldPresentation.isConfirmed(coordinator.batteryHold, at: .now) else { return }
        liveActivities?.show(hold, siteID: site.id, timeZone: timeZone)
    }

    private func send(_ command: BatteryHoldCommand) {
        guard coordinator.selectedSiteID == site.id else { return }
        guard !coordinator.batteryHold.isRefreshing else {
            showingRefreshNotice = true
            return
        }
        let generation = coordinator.siteGeneration
        let holdID = coordinator.batteryHold.response?.hold?.id
        Task {
            guard coordinator.siteGeneration == generation,
                  coordinator.batteryHold.response?.hold?.id == holdID else { return }
            await coordinator.sendBatteryHoldCommand(command) { showingRefreshNotice = true }
        }
    }

    private func reconnect() {
        guard let reconnectTesla else { return }
        dismiss()
        Task { await reconnectTesla.perform() }
    }

    private func refresh() { Task { await refreshData(verify: verifyHomeRefresh) } }

    func refreshData(verify: HomeRefreshCheck?) async {
        if let verify, !(await verify()) { return }
        guard coordinator.selectedSiteID == site.id else { return }
        await coordinator.refreshAll(trigger: .userGesture)
        guard coordinator.selectedSiteID == site.id, !Task.isCancelled else { return }
        await coordinator.refreshBatteryHold()
    }

    private func refreshWhileActive() async {
        guard scenePhase == .active else { return }
        var force = true
        while !Task.isCancelled, coordinator.selectedSiteID == site.id {
            await coordinator.refreshBatteryHold(force: force)
            if force, coordinator.batteryHold.response != nil,
               coordinator.batteryHold.response?.hold == nil,
               coordinator.batteryHoldStateOfCharge(at: .now) == nil {
                await coordinator.refreshAll(trigger: .automaticRecovery)
            }
            force = false
            do { try await Task.sleep(for: .seconds(60)) } catch { return }
        }
    }
}

struct BatterySaverArrangement {
    private static let gap: CGFloat = 32
    let split: Bool

    init(width: CGFloat, textSize: DynamicTypeSize) {
        split = width >= 2 * 300 + Self.gap && textSize <= .xLarge
    }

    var layout: AnyLayout {
        split
            ? AnyLayout(HStackLayout(alignment: .top, spacing: Self.gap))
            : AnyLayout(VStackLayout(alignment: .leading, spacing: 12))
    }
}
