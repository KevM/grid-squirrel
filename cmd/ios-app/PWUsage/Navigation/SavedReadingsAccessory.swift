import SwiftUI

struct SavedReadingsAccessory: View {
    let updated: Date?

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: "wifi.slash")
                .foregroundStyle(.secondary)
                .accessibilityHidden(true)
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) {
                    title
                    timestamp
                }
                .fixedSize()
                VStack(alignment: .leading, spacing: 1) {
                    title
                    timestamp
                }
            }
        }
        .padding(.horizontal, 12)
        .accessibilityElement(children: .combine)
    }

    private var title: some View {
        Text("Saved readings").font(.subheadline.weight(.semibold))
    }

    private var timestamp: some View {
        Group {
            if let updated {
                Text(updated, format: .dateTime.month().day().hour().minute())
            } else {
                Text("Update time unavailable")
            }
        }
        .font(.caption)
        .foregroundStyle(.secondary)
    }
}
