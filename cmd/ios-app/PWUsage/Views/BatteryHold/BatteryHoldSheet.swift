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
    @State private var expanded = false
    @State private var sheet = BatterySaverSheetModel()

    private var screen: BatterySaverScreen {
        coordinator.batteryHoldModel.screen(for: site.id)
    }

    private var lookup: BatterySaverScreen.Lookup? {
        screen.lookup(active: scenePhase == .active, id: sheet.lookupID)
    }

    private var preferredSize: PresentationDetent {
        guard let height = screen.height(accessibility: dynamicTypeSize.isAccessibilitySize,
                                         largeText: dynamicTypeSize > .xLarge) else { return .large }
        return .height(height)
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
                    let status = screen.status(at: now)
                    if let response = coordinator.batteryHold.response {
                        if let notice = response.notice {
                            BatteryHoldNoticeSection(
                                notice: notice, canDismiss: canControl(at: now),
                                onDismiss: dismissNotice)
                        }
                        if status == .interrupted {
                            Section {
                                ProgressView("Waiting for Battery Saver to respond…")
                            }
                        } else if status == .lastConfirmed {
                            Section {
                                Label("Showing last confirmed status", systemImage: "clock.badge.exclamationmark")
                                    .foregroundStyle(.secondary)
                                Text("Current status is needed before changing Battery Saver. Try again to update it.")
                            }
                        }
                        if screen.showsContent {
                            saverContent(response, at: now)
                        }
                    } else if status == .unavailable {
                        ContentUnavailableView("Battery Saver Unavailable", systemImage: "battery.0percent",
                                               description: Text("Refresh to load the current Battery Saver status."))
                    }
                    if screen.showsProgress {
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
                        Button("Battery Saver Details", systemImage: "info.circle") { sheet.showingDetails = true }
                            .labelStyle(.iconOnly)
                    }
                }
            }
            .navigationDestination(isPresented: $sheet.showingDetails) {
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
                await refreshData(verify: verifyHomeRefresh, renewReserve: true)
            }
        }
        .alert("Battery Saver was checking its status", isPresented: $sheet.showingRefreshNotice) {
            Button("OK", role: .cancel) { }
        } message: {
            Text("No change was sent. Try again when the status check finishes.")
        }
        .task(id: lookup) { [lookup] in
            await sheet.pollReserve(lookup, model: coordinator.batteryHoldModel,
                                    site: site.id, active: { scenePhase == .active })
        }
        .task(id: scenePhase) { await refreshWhileActive() }
        .onChange(of: coordinator.batteryHold.response?.hold?.id) { _, _ in
            sheet.holdChanged()
        }
        .onChange(of: coordinator.selectedSiteID) { _, _ in dismiss() }
        .presentationDetents([preferredSize, .large], selection: selectedSize)
        .presentationDragIndicator(.visible)
        .interactiveDismissDisabled(coordinator.batteryHold.isSubmitting)
    }

    private func elevatedUsageKW(at now: Date) -> Double? {
        screen.elevatedUsageKW(
            power: coordinator.power.response, unavailable: coordinator.livePowerIsUnavailable,
            day: coordinator.todayFlowDay, earlier: coordinator.todayFlowDayIsFromEarlierDay, now: now
        )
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
        let preview = screen.preview(charge: charge, selection: sheet.reserveChoice)
        let arrangement = BatterySaverArrangement(width: rowWidth, textSize: dynamicTypeSize)
        return arrangement.layout {
            VStack(alignment: .leading, spacing: 12) {
                siteHeader(active: response.hold != nil && coordinator.batteryHold.statusIsCurrent(at: now))
                BatteryHoldReserveSummary(
                    charge: charge, target: response.hold?.targetReserve ?? preview?.target,
                    reserve: response.hold.map { .original($0.originalReserve) }
                        ?? .setup(screen.reserveStatus(sheet.reserve, at: now)),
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
                    onStart: start, duration: $sheet.duration, reserve: $sheet.reserveChoice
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
        screen.chargeHistory(charge, day: coordinator.todayFlowDay, earlier: coordinator.todayFlowDayIsFromEarlierDay)
    }

    private func needsRetry(at now: Date) -> Bool {
        BatteryHoldPresentation.needsRetry(
            coordinator.batteryHold, charge: coordinator.batteryHoldStateOfCharge(at: now), at: now
        )
    }

    private var hasTariff: Bool {
        BatterySaverScreen.hasTariff(coordinator.bill.response?.loadTiming?.hasTariff,
                                     fallback: coordinator.loadTimingProjection(at: .now).activeTariff)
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
        guard screen.canShowActivity(holdID: hold.id, now: .now) else { return }
        liveActivities?.show(hold, siteID: site.id, timeZone: timeZone)
    }

    private func send(_ command: BatteryHoldCommand) {
        Task { [screen] in
            await sheet.send(command, tapped: screen, model: coordinator.batteryHoldModel)
        }
    }

    private func reconnect() {
        guard let reconnectTesla else { return }
        dismiss()
        Task { await reconnectTesla.perform() }
    }

    private func refresh() { Task { await refreshData(verify: verifyHomeRefresh) } }

    func refreshData(verify: HomeRefreshCheck?, renewReserve: Bool = false) async {
        await sheet.refresh(
            model: coordinator.batteryHoldModel, site: site.id,
            verify: { await verify?() ?? true },
            refreshHome: { await coordinator.refreshAll(trigger: .userGesture) },
            renewReserve: renewReserve)
    }

    private func refreshWhileActive() async {
        guard scenePhase == .active else { return }
        await coordinator.batteryHoldModel.poll(siteID: site.id, surface: .sheet) {
            if coordinator.batteryHoldStateOfCharge(at: .now) == nil {
                await coordinator.refreshAll(trigger: .automaticRecovery)
            }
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
