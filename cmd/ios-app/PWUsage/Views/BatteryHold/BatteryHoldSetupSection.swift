import PWUsageCore
import SwiftUI

struct BatteryHoldSetupSection: View {
    let charge: BatteryHoldCharge?
    let currentReserve: Int?
    let checkingReserve: Bool
    let hasTariff: Bool
    let requiresReserveChoice: Bool
    let canStart: Bool
    let onStart: (BatteryHoldChoice) -> Void
    @State private var mode: BatteryHoldMode = .auto
    @State private var hours = 4
    @State private var reserve = 100

    private var preview: BatteryHoldSetupPreview? {
        guard let charge else { return nil }
        return BatteryHoldSetupPreview(charge: charge, requiresChoice: requiresReserveChoice, selection: reserve)
    }

    var body: some View {
        Section("Turn On Battery Saver") {
            BatteryHoldReserveSummary(preview: preview, currentReserve: currentReserve,
                                      checkingReserve: checkingReserve)
            if let preview {
                if preview.showsChoice {
                    Picker("Temporary reserve", selection: $reserve) {
                        Text("80%").tag(80)
                        Text("100%").tag(100)
                    }
                    .pickerStyle(.segmented)
                    .frame(minHeight: 44)
                    Text("80% lets your Powerwall power your home down to 80%, then saves the rest. "
                        + "100% keeps it from discharging at all.")
                        .font(.subheadline).foregroundStyle(.secondary)
                } else if preview.target == 80 && preview.charge.percent > 80 {
                    Text("Your Powerwall can discharge to 80% before Battery Saver keeps the rest.")
                        .foregroundStyle(.secondary)
                }
                Picker("Duration", selection: $mode) {
                    Text("Auto-detect").tag(BatteryHoldMode.auto)
                    Text("Fixed duration").tag(BatteryHoldMode.timer)
                }
                if mode == .auto {
                    Text("Restores your backup reserve automatically when the job finishes.")
                        .foregroundStyle(.secondary)
                } else {
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 64))]) {
                        ForEach([2, 4, 6, 8], id: \.self) { duration in
                            Button { hours = duration } label: {
                                Text("\(duration) h").frame(maxWidth: .infinity, minHeight: 44)
                            }
                            .buttonStyle(.bordered)
                            .tint(hours == duration ? Color.emphasis : .secondary)
                            .accessibilityLabel("\(duration) hours")
                            .accessibilityAddTraits(hours == duration ? .isSelected : [])
                        }
                    }
                    Stepper("\(hours) hours", value: $hours, in: 1 ... 24)
                        .accessibilityLabel("Custom Battery Saver duration")
                        .accessibilityValue("\(hours) hours")
                    Text("Stays on for the full duration, even if the job finishes early.")
                        .foregroundStyle(.secondary)
                }
                Button("Turn On at \(BatteryHoldPresentation.reserveText(preview.target))",
                       systemImage: "battery.100percent", action: {
                           onStart(.init(mode: mode, durationHours: hours, reserveChoice: preview.reserveChoice))
                       })
                       .disabled(!canStart)
                       .accessibilityInputLabels(["Turn on Battery Saver", "Battery Saver"])
            } else {
                Text("A recent battery charge reading is needed to turn on Battery Saver. Try again to update it.")
                    .foregroundStyle(.secondary)
            }
            if !hasTariff {
                Text("Add a rate plan on the website before turning on Battery Saver.")
                    .foregroundStyle(.secondary)
            }
        }
        .disabled(!canStart)
    }
}
