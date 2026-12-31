import PWUsageCore
import SwiftUI

struct SmartShiftEfficiencyPrompt: View {
    let onOpenCarSettings: () -> Void

    var body: some View {
        Button(action: onOpenCarSettings) {
            LoadTimingCard {
                let value = CarDrivingUnits.crossoverMiPerKwh.formatted(.number.precision(.fractionLength(1)))
                Text("We estimate driving efficiency at \(value) mi/kWh.")
                    .font(.subheadline).foregroundStyle(.secondary)
                Text("Set Driving Efficiency")
                    .font(.subheadline.weight(.semibold)).foregroundStyle(Color.emphasis)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

/// A car with no calendar is invited to link one, below its start times.
struct SmartShiftCalendarInvitation: View {
    static let title = "Plan around your calendar"
    static let text = "Link a calendar to schedule EV charging automatically."
    static let buttonTitle = "Set Up"

    let onOpenCalendarSettings: () -> Void

    var body: some View {
        LoadTimingCard {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 12) {
                    words
                    Spacer(minLength: 8)
                    button
                }
                VStack(alignment: .leading, spacing: 8) {
                    words
                    button
                }
            }
        }
    }

    private var words: some View {
        HStack(spacing: 12) {
            Image(systemName: "calendar.badge.plus").font(.title3).foregroundStyle(Color.emphasis)
            VStack(alignment: .leading, spacing: 2) {
                Text(Self.title).font(.subheadline.weight(.semibold))
                Text(Self.text).font(.caption).foregroundStyle(.secondary)
            }
        }
    }

    private var button: some View {
        Button(Self.buttonTitle, action: onOpenCalendarSettings)
            .buttonStyle(.bordered)
            .frame(minHeight: 44)
    }
}
