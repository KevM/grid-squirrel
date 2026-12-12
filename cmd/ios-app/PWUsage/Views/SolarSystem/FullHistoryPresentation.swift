import Foundation
import PWUsageCore

/// The words and the action of the Solar System screen's "Full History" row, the tab accessory and the
/// Savings and Payback notes. The strings match `cmd/next-app/src/lib/full-history/full-history-copy.ts`
/// word for word, except the `covered` status line and the row title "Full History", which only iOS
/// has; change both sides together.
struct FullHistoryPresentation: Equatable {
    enum Action: Equatable { case load, reconnectTesla, addRatePlan }

    static let title = "Full History"
    static let reason =
        "PWUsage is free, and loading years of Tesla data has a real cost, so it loads once you’re settled in."
    private static let teslaLine = "Your full history loads after you reconnect Tesla."

    /// One quiet line with the offer, the progress or the fix; empty when there is nothing to say.
    let statusLine: String
    /// Why the history loads once the site is settled in; only while locked.
    let reason: String?
    let action: Action?
    /// The accessory's second line.
    let accessoryDetail: String

    /// `installed` is the site's install day ("yyyy-MM-dd"); the access's `historyStart` stands in without it.
    init(access: HistoryAccess, installed: String?) {
        accessoryDetail = access.loadedBack.map { "Back to \(Self.formatMonthYear($0))" } ?? ""
        reason = access.state == .locked ? Self.reason : nil
        switch access.state {
        case .available:
            let back = Self.formatMonthYear(installed ?? access.historyStart)
            statusLine = "Bring in your energy history back to \(back), so Savings and Payback cover every year. "
                + "It loads in the background over a few hours."
            action = .load
        case .loading:
            if access.blockedBy == .tesla {
                (statusLine, action) = (Self.teslaLine, .reconnectTesla)
            } else {
                statusLine = access.loadedBack.map { "Loading history, back to \(Self.formatMonthYear($0)) so far." }
                    ?? "Loading history."
                action = nil
            }
        case .locked:
            (statusLine, action) = Self.lockedLine(access)
        case .covered:
            statusLine = "All available history is loaded, back to "
                + "\(Self.format(access.loadedBack ?? access.historyStart))."
            action = nil
        }
    }

    private static func lockedLine(_ access: HistoryAccess) -> (String, Action?) {
        if access.activeDays < access.daysNeeded {
            return (
                "Your full history loads once you’ve used PWUsage on \(access.daysNeeded) days. "
                    + "\(access.activeDays) so far.",
                nil
            )
        }
        if let availableOn = access.availableOn {
            return ("Your full history is available from \(format(availableOn)).", nil)
        }
        switch access.blockedBy {
        case .ratePlan: return ("Add your rate plan to load your full history.", .addRatePlan)
        case .tesla: return (teslaLine, .reconnectTesla)
        case .noData, nil: return ("", nil)
        }
    }

    /// "Mar 3, 2023" for a "yyyy-MM-dd" day.
    static func format(_ day: String) -> String {
        formatted(day, Date.FormatStyle(date: .abbreviated, time: .omitted, timeZone: .gmt))
    }

    /// "Mar 2023" for a "yyyy-MM-dd" day.
    static func formatMonthYear(_ day: String) -> String {
        formatted(day, Date.FormatStyle(timeZone: .gmt).month(.abbreviated).year())
    }

    private static func formatted(_ day: String, _ style: Date.FormatStyle) -> String {
        let parser = DateFormatter()
        parser.calendar = Calendar(identifier: .gregorian)
        parser.locale = Locale(identifier: "en_US_POSIX")
        parser.timeZone = .gmt
        parser.dateFormat = "yyyy-MM-dd"
        guard let date = parser.date(from: day) else { return day }
        return date.formatted(style.locale(Locale(identifier: "en_US")))
    }
}
