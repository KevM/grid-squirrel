import PWUsageCore
import SwiftUI

/// One linked calendar in EV Calendars: where it's from and how many trips it brought. Sync status shows only
/// when something is wrong.
struct EvCalendarRow: View {
    let color: EvCalendarColor
    let title: String
    let subtitle: String?
    let problem: EvCalendarSyncStatusPresentation.Summary?

    /// `tripCount` is nil until the trips are known.
    init(_ subscription: EvCalendarSubscription, tripCount: Int?) {
        let status = EvCalendarSyncStatusPresentation.summary(for: subscription.lastStatus)
        color = EvCalendarColor(subscription)
        title = EvCalendarSettingsView.displayName(subscription)
        problem = status.isProblem ? status : nil
        let provider = CalendarProviderGuide.name(forHost: subscription.urlHost)
        let detail: String? = if status.isProblem {
            nil
        } else if [nil, "pending"].contains(subscription.lastStatus) {
            status.label
        } else {
            tripCount.map(Self.tripText)
        }
        let parts = [provider == title ? nil : provider, detail].compactMap(\.self)
        subtitle = parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    private static func tripText(_ count: Int) -> String {
        switch count {
        case 0: "No upcoming trips"
        case 1: "1 upcoming trip"
        default: "\(count) upcoming trips"
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 6) {
                Image(systemName: "circle.fill")
                    .font(.caption2)
                    .foregroundStyle(color.tint)
                    .accessibilityLabel(color.rawValue.capitalized)
                Text(title)
            }
            if let subtitle {
                Text(subtitle)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
            if let problem {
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
