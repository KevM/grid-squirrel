import PWUsageCore

struct EvCalendarRowContent {
    static func displayName(_ subscription: EvCalendarSubscription) -> String {
        subscription.label.isEmpty ? CalendarProviderGuide.name(forHost: subscription.urlHost) : subscription.label
    }

    let color: EvCalendarColor
    let title: String
    let subtitle: String?
    let problem: EvCalendarSyncStatusPresentation.Summary?

    /// `tripCount` is nil until the trips are known.
    init(_ subscription: EvCalendarSubscription, tripCount: Int?) {
        let status = EvCalendarSyncStatusPresentation.summary(for: subscription.lastStatus)
        color = EvCalendarColor(subscription)
        title = Self.displayName(subscription)
        problem = status.isProblem ? status : nil
        let provider = CalendarProviderGuide.name(forHost: subscription.urlHost)
        let detail: String? = if status.isProblem {
            nil
        } else if status.status == .pending {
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
}
