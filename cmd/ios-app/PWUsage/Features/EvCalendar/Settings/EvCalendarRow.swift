import PWUsageCore
import SwiftUI

/// One linked calendar in EV Calendars: where it's from and how many trips it brought. Sync status shows only
/// when something is wrong.
struct EvCalendarRow: View {
    let content: EvCalendarRowContent

    init(_ subscription: EvCalendarSubscription, tripCount: Int?) {
        content = EvCalendarRowContent(subscription, tripCount: tripCount)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 6) {
                Image(systemName: "circle.fill")
                    .font(.caption2)
                    .foregroundStyle(content.color.tint)
                    .accessibilityLabel(content.color.rawValue.capitalized)
                Text(content.title)
            }
            if let subtitle = content.subtitle {
                Text(subtitle)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
            if let problem = content.problem {
                // Not a Label: a list gives its icon a column of its own, out of line with the rest of the row.
                Text("\(Image(systemName: problem.systemImage)) \(problem.label)")
                    .font(.subheadline)
                    .foregroundStyle(problem.color)
                    .accessibilityLabel(problem.label)
                if let detail = problem.detail {
                    Text(detail)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
        }
        .padding(.vertical, 2)
    }
}

extension EvCalendarSyncStatusPresentation.Summary {
    var color: Color {
        switch status {
        case .synced: .green
        case .pending: .secondary
        case .warning: .orange
        case .failure: .red
        }
    }
}
