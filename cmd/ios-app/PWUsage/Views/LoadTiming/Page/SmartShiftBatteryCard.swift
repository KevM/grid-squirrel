import PWUsageCore
import SwiftUI

struct SmartShiftBatteryCard: View {
    let level: SmartShiftBatteryLevel
    let onEdit: () -> Void

    var body: some View {
        LoadTimingCard {
            VStack(alignment: .leading, spacing: 10) {
                // At the largest text sizes the title would squeeze into a sliver beside the button.
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(level.title).font(.headline).lineLimit(1)
                        Spacer(minLength: 8)
                        editButton
                    }
                    VStack(alignment: .leading, spacing: 0) {
                        Text(level.title).font(.headline)
                        editButton
                    }
                }
                bar
                Text(level.targetLine).font(.subheadline).foregroundStyle(.secondary)
            }
        }
    }

    private var editButton: some View {
        Button("Edit", action: onEdit)
            .font(.subheadline.weight(.semibold))
            .frame(minWidth: 44, minHeight: 44)
            .accessibilityLabel("Edit battery level")
    }

    /// Battery is green. The target is a notch, so the bar reads without a legend.
    private var bar: some View {
        GeometryReader { proxy in
            ZStack(alignment: .leading) {
                Capsule().fill(Color.secondary.opacity(0.2))
                Capsule().fill(Color.green).frame(width: proxy.size.width * level.percent / 100)
                Capsule().fill(.primary.opacity(0.55))
                    .frame(width: 2, height: 14)
                    .offset(x: max(0, proxy.size.width * level.target / 100 - 1))
            }
            .frame(height: 8)
            .frame(maxHeight: .infinity)
        }
        .frame(height: 14)
        .accessibilityHidden(true)
    }
}
