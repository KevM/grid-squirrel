import Foundation
import PWUsageCore

/// Maps server-reported calendar sync statuses (`EvCalendarSubscription.lastStatus`) into
/// calm, actionable user-facing copy shared by Settings and Smart Shift.
enum EvCalendarSyncStatusPresentation {
    enum Status {
        case synced, pending, warning, failure
    }

    struct Summary {
        let label: String
        let detail: String?
        let systemImage: String
        let status: Status
        var isProblem: Bool { status == .warning || status == .failure }
    }

    static func summary(for status: String?) -> Summary {
        switch status {
        case "ok", "not_modified":
            Summary(label: "Synced", detail: nil, systemImage: "checkmark.circle.fill", status: .synced)
        case "no_home_location":
            warning("Home location needed", "Set your home location to calculate driving distances.")
        case "no_cars":
            warning("EV setup needed", "Add an electric car with driving efficiency in Smart Shift → Manage Jobs.")
        case "maps_unavailable":
            warning("Routing unavailable", "Apple Maps routing is not configured on this server.")
        case "too_large":
            failure("Calendar too large", "This feed exceeded the size limit. Try linking a smaller calendar.")
        case "not_calendar":
            failure("Not an .ics feed", "Link did not return a calendar file. Check that you copied the iCal link.")
        case "http_error", "network", "timeout", "too_many_redirects", "blocked_address":
            failure("Could not reach calendar", "Check that the link is still active and reachable via HTTPS.")
        case "maps_rate_limited", "maps_error":
            Summary(
                label: "Routing temporarily busy", detail: "Will retry on the next refresh.",
                systemImage: "clock.badge.exclamationmark", status: .warning
            )
        case nil, "pending":
            Summary(label: "Pending sync", detail: nil, systemImage: "clock", status: .pending)
        default:
            warning("Sync issue", "Try syncing again.")
        }
    }

    private static func warning(_ label: String, _ detail: String) -> Summary {
        Summary(
            label: label, detail: detail,
            systemImage: "exclamationmark.triangle.fill", status: .warning
        )
    }

    private static func failure(_ label: String, _ detail: String) -> Summary {
        Summary(label: label, detail: detail, systemImage: "xmark.circle.fill", status: .failure)
    }

    /// A server timestamp as "Dec 12, 2026 at 3:30 PM", or nil when it doesn't parse.
    static func lastChecked(_ iso: String, locale: Locale) -> String? {
        let withFrac = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
        let plain = Date.ISO8601FormatStyle(includingFractionalSeconds: false)
        guard let date = (try? withFrac.parse(iso)) ?? (try? plain.parse(iso)) else { return nil }
        return date.formatted(Date.FormatStyle(date: .abbreviated, time: .shortened, locale: locale))
    }

    static func formatError(_ error: Error, fallback: String) -> String {
        if case PWUsageAPIError.requestRejected(statusCode: 404, _) = error {
            return "EV Calendar API (404) is not available on this server yet."
        }
        return (error as? PWUsageAPIError)?.errorDescription ?? fallback
    }
}
