import SwiftUI

/// Charge changes stay with the answer they affect.
struct SmartShiftAnswerCard: View {
    let answer: SmartShiftAnswer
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
            if let error { Text(error).font(.callout).foregroundStyle(.red) }
            if answer.adjustment != nil, let restore {
                Button("Restore recommendation", action: restore)
                    .font(.subheadline.weight(.medium)).frame(minHeight: 44)
                    .accessibilityHint("Removes all charge changes for this car and updates enabled reminders.")
            }
        }
    }
}
