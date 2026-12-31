import SwiftUI

/// Charge changes stay with the answer they affect.
struct SmartShiftAnswerCard: View {
    let answer: SmartShiftAnswer
    var save: (() -> Void)?
    var restore: (() -> Void)?
    var error: String?

    var body: some View {
        LoadTimingCard {
            VStack(alignment: .leading, spacing: 6) {
                if let change = answer.adjustment {
                    Label(change.title, systemImage: "clock.arrow.2.circlepath")
                        .font(.subheadline.bold()).foregroundStyle(Color.emphasis)
                }
                Text(answer.headline)
                    .font(.title2.weight(.bold))
                    .accessibilityAddTraits(.isHeader)
                if let savings = answer.savings {
                    Text(savings).font(.headline).foregroundStyle(Color.emphasis)
                }
                if let detail = answer.detail {
                    Text(detail).font(.subheadline).foregroundStyle(.secondary)
                }
                if let nextCharge = answer.nextCharge {
                    Text(nextCharge).font(.footnote).foregroundStyle(.secondary).padding(.top, 2)
                }
                if let comparison = answer.adjustment?.comparison {
                    Text(comparison).font(.footnote).foregroundStyle(.secondary)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
            if answer.adjustment != nil, let restore {
                if let error { Text(error).font(.callout).foregroundStyle(.red) }
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 12) { actions(restore) }.fixedSize(horizontal: true, vertical: false)
                    VStack(alignment: .leading) { actions(restore) }
                }
            }
        }
    }

    @ViewBuilder private func actions(_ restore: @escaping () -> Void) -> some View {
        if let save {
            Button("Save", action: save).buttonStyle(.borderedProminent).frame(minHeight: 44)
                .accessibilityHint("Saves charge changes and updates enabled reminders on this device.")
        }
        Button("Restore recommendation", action: restore)
            .font(.subheadline.weight(.medium)).frame(minHeight: 44)
            .accessibilityHint("Removes all saved and unsaved charge changes for this car.")
    }
}
