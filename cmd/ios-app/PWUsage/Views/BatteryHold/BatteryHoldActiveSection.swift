import PWUsageCore
import SwiftUI

struct BatteryHoldActiveSection: View {
    let showsDivider: Bool
    let hold: BatteryHold
    let timeZone: String
    let now: Date
    let progressTitle: String?
    let restoreAvailable: Bool
    let onRestore: () -> Void
    var liveActivity: BatteryHoldLiveActivityOffer?
    var canShowLiveActivity = false
    var onShowLiveActivity: () -> Void = {}
    @State private var isConfirmingRestore = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if showsDivider { Divider() }
            if let monitoring = hold.monitoring {
                VStack(alignment: .leading, spacing: 4) {
                    if let load = BatteryHoldPresentation.loadSummary(monitoring, at: now) {
                        Text(load)
                    }
                    Text(BatteryHoldPresentation.nextCheckText(monitoring, at: now))
                        .foregroundStyle(.secondary)
                }
            } else if hold.mode == .auto {
                Text("Waiting for the first check")
                    .foregroundStyle(.secondary)
            }
            Text(BatteryHoldPresentation.restorationText(hold, timeZone: timeZone, at: now))
                .font(.subheadline)
                .foregroundStyle(.secondary)
            restoreButton
            if liveActivity == .available {
                Button("Show on Lock Screen", action: onShowLiveActivity)
                    .buttonStyle(.borderless)
                    .disabled(!canShowLiveActivity)
            }
        }
    }

    private var restoreButton: some View {
        Button(action: confirmRestore) {
            Text("Turn Off Battery Saver")
                .font(.headline)
                .multilineTextAlignment(.center)
                .frame(maxWidth: .infinity, minHeight: 44)
        }
        .buttonStyle(BatterySaverButtonStyle(available: restoreAvailable, progressTitle: progressTitle))
        .disabled(!restoreAvailable)
        .confirmationDialog("Turn Off Battery Saver?", isPresented: $isConfirmingRestore,
                            titleVisibility: .visible) {
            Button("Turn Off Battery Saver", action: onRestore).disabled(!restoreAvailable)
            Button("Cancel", role: .cancel) { }
        } message: {
            Text(BatteryHoldPresentation.restoreConfirmationText(originalReserve: hold.originalReserve))
        }
    }

    private func confirmRestore() { isConfirmingRestore = true }
}

struct BatteryHoldDetails: View {
    let hold: BatteryHold
    let timeZone: String
    let now: Date
    let current: Bool
    let liveActivity: BatteryHoldLiveActivityOffer?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                if !current {
                    Label("Showing last confirmed status", systemImage: "clock.badge.exclamationmark")
                        .foregroundStyle(.secondary)
                }
                Text("Restoration").font(.headline)
                Text(BatteryHoldPresentation.restorationText(hold, timeZone: timeZone, at: now))
                if hold.mode == .auto {
                    Text(BatteryHoldPresentation.safetyText(hold, timeZone: timeZone))
                }
                if let monitoring = hold.monitoring {
                    Divider()
                    Text("Monitoring").font(.headline)
                    Text(BatteryHoldPresentation.monitoringText(monitoring, at: now))
                    LabeledContent("Last checked",
                                   value: monitoring.checkedAt.formatted(date: .omitted, time: .shortened))
                    if let sampledAt = monitoring.sampledAt {
                        LabeledContent("Usage reading", value: sampledAt.formatted(date: .omitted, time: .shortened))
                    }
                }
                if hold.mode == .auto { Text("Home usage is checked every 5 minutes.") }
                if let liveActivity { lockScreen(liveActivity) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding()
        }
        .navigationTitle("Battery Saver Details")
        .navigationBarTitleDisplayMode(.inline)
    }

    @ViewBuilder private func lockScreen(_ offer: BatteryHoldLiveActivityOffer) -> some View {
        let limit = BatteryHoldPresentation.liveActivityLimitText(hold, at: now)
        if offer != .available || limit != nil {
            Divider()
            Text("Lock Screen").font(.headline)
            switch offer {
            case .showing: Text("Following Battery Saver on your Lock Screen.")
            case .available: EmptyView()
            case .disabled:
                Text("Turn on Live Activities for \(Brand.name) in Settings "
                    + "to follow Battery Saver on your Lock Screen.")
            }
            if offer != .disabled, let limit { Text(limit).font(.footnote).foregroundStyle(.secondary) }
        }
    }
}
