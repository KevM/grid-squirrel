import SwiftUI

/// A temporary change stays with the answer it affects.
struct SmartShiftAnswerCard: View {
    let answer: SmartShiftAnswer
    var restore: (() -> Void)?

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
                Button(action: restore) {
                    Label("Restore recommendation", systemImage: "arrow.uturn.backward")
                        .font(.subheadline.weight(.medium)).frame(minHeight: 44)
                }
                .accessibilityHint("Discards all charge moves and skips in this preview.")
            }
        }
    }
}
