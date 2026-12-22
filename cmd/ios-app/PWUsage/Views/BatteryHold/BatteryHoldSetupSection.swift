import PWUsageCore
import SwiftUI

enum BatterySaverDuration: Hashable {
    case automatic
    case timer(Int)

    var title: String {
        switch self {
        case .automatic: "Until job ends"
        case .timer(let hours): hours == 1 ? "1 hour" : "\(hours) hours"
        }
    }

    func choice(reserve: Int?) -> BatteryHoldChoice {
        switch self {
        case .automatic: BatteryHoldChoice(reserveChoice: reserve)
        case .timer(let hours): BatteryHoldChoice(mode: .timer, durationHours: hours, reserveChoice: reserve)
        }
    }
}

struct BatteryHoldSetupSection: View {
    let preview: BatteryHoldSetupPreview?
    let refreshing: Bool
    let progressTitle: String?
    let hasTariff: Bool
    let canConfigure: Bool
    let onStart: (BatteryHoldChoice) -> Void
    @Binding var duration: BatterySaverDuration
    @Binding var reserve: Int

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            setupContent
        }
        .disabled(!canConfigure)
    }

    @ViewBuilder private var setupContent: some View {
        if let preview {
            if preview.showsChoice {
                Picker("Temporary reserve", selection: $reserve) {
                    Text("80%").tag(80)
                    Text("100%").tag(100)
                }
                .pickerStyle(.segmented)
                .frame(minHeight: 44)
            }
            if preview.target == 80 && preview.charge.percent > 80 {
                Text("Your Powerwall can discharge to 80%.")
                    .font(.subheadline).foregroundStyle(.secondary)
            }
            Divider()
            durationMenu
            Divider()
            startButton(preview)
        } else {
            Text("Refresh to check your battery charge.")
                .foregroundStyle(.secondary)
        }
        if !hasTariff {
            Text("Add a rate plan on the website before turning on Battery Saver.")
                .foregroundStyle(.secondary)
        }
    }

    private func durationOption(_ option: BatterySaverDuration) -> some View {
        Button {
            duration = option
        } label: {
            if duration == option {
                Label(option.title, systemImage: "checkmark")
            } else {
                Text(option.title)
            }
        }
        .accessibilityAddTraits(duration == option ? .isSelected : [])
    }

    private var durationMenu: some View {
        LabeledContent("Duration") {
            Menu {
                durationOption(.automatic)
                Divider()
                ForEach([2, 4, 6, 8], id: \.self) { hours in
                    durationOption(.timer(hours))
                }
                Menu("More Durations") {
                    ForEach(1 ... 24, id: \.self) { hours in
                        durationOption(.timer(hours))
                    }
                }
            } label: {
                HStack(spacing: 6) {
                    Text(duration.title)
                    Image(systemName: "chevron.up.chevron.down").font(.caption.bold())
                }
                .frame(minHeight: 44)
            }
            .accessibilityLabel("Duration")
            .accessibilityValue(duration.title)
        }
    }

    private var restorationNote: some View {
        // Reserve the same space for either explanation, including at larger text sizes.
        ZStack(alignment: .leading) {
            Text("Restores your backup reserve when the job ends.")
                .opacity(duration == .automatic ? 1 : 0)
                .accessibilityHidden(duration != .automatic)
            Text("Restores your backup reserve when the timer ends, even if the job ends early.")
                .opacity(duration == .automatic ? 0 : 1)
                .accessibilityHidden(duration == .automatic)
        }
        .font(.subheadline)
        .foregroundStyle(.secondary)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func startButton(_ preview: BatteryHoldSetupPreview) -> some View {
        VStack(spacing: 10) {
            restorationNote
            Button {
                guard !refreshing else { return }
                onStart(duration.choice(reserve: preview.reserveChoice))
            } label: {
                Text("Turn On Battery Saver")
                    .font(.headline)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: .infinity, minHeight: 44)
            }
            .buttonStyle(BatterySaverButtonStyle(available: canConfigure, progressTitle: progressTitle))
            .allowsHitTesting(!refreshing)
            .accessibilityValue("Temporary reserve \(preview.target)%")
            .accessibilityInputLabels(["Turn on Battery Saver", "Battery Saver"])
        }
    }
}

struct BatterySaverButtonStyle: ButtonStyle {
    let available: Bool
    let progressTitle: String?

    func makeBody(configuration: Configuration) -> some View {
        Group {
            if let progressTitle {
                HStack(spacing: 10) {
                    ProgressView()
                        .tint(.secondary)
                        .accessibilityHidden(true)
                    Text(progressTitle)
                        .font(.headline)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(.horizontal, 16)
                .frame(maxWidth: .infinity, minHeight: 44)
            } else {
                configuration.label
            }
        }
        .padding(.vertical, 4)
        .foregroundStyle(available ? Color.onEmphasis : Color.secondary)
        .background(available ? Color.emphasis : Color(uiColor: .quaternarySystemFill), in: Capsule())
        .opacity(configuration.isPressed ? 0.75 : 1)
    }
}
