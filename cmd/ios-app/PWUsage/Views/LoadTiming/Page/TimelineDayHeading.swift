import Foundation
import PWUsageCore
import SwiftUI

struct TimelineDayHeading: View {
    let section: TimelineDaySection
    let today: Bool
    let folded: Bool
    let floor: Double
    @Environment(\.timeZone) private var zone

    var body: some View {
        let day = section.day
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(today ? "Today" : day.date.formatted(Date.FormatStyle(timeZone: zone).weekday(.wide)))
                Spacer()
                Text(day.end.map { "Ends at \(Int($0.rounded()))%" } ?? "End unknown")
                    .font(.caption).foregroundStyle(.secondary)
                if !section.compact {
                    Image(systemName: folded ? "chevron.right" : "chevron.down").font(.caption)
                }
            }
            .font(.subheadline.bold())
            if section.compact, !section.rows.isEmpty {
                Text("Other driving").font(.caption).foregroundStyle(.secondary)
            }
            if folded, !section.compact {
                Text(section.summary).font(.caption).foregroundStyle(.secondary)
                if let low = day.low, low <= floor + 5 {
                    Text("Low of \(Int(low.rounded()))%").font(.caption.bold()).gaugeMark(day.id + "-low", low)
                }
            }
            if day.needsStop {
                Label("Plan a charging stop before you leave.", systemImage: "exclamationmark.triangle")
                    .font(.callout)
            }
        }
    }
}
