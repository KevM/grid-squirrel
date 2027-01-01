import Foundation
import PWUsageCore

/// Which tab accessory the full history shows, if any: the offer, the progress while it loads, or the
/// one-time finish notice. Nil when nothing should show.
enum FullHistoryAccessoryKind: Equatable {
    case offer, loading, done

    /// A due finish notice wins; then the load in progress; then the offer until it is dismissed.
    static func resolve(
        _ access: HistoryAccess, isOfferDismissed: Bool, finishNotice: FullHistoryFinishNotice?
    ) -> FullHistoryAccessoryKind? {
        if finishNotice != nil, access.state == .covered { return .done }
        switch access.state {
        case .loading: return access.blockedBy == .tesla ? nil : .loading
        case .available: return isOfferDismissed ? nil : .offer
        case .locked, .covered: return nil
        }
    }
}

/// The words and the action of the Solar System screen's "Full History" row, the tab accessory and the
/// Savings and Payback notes. The strings match `cmd/next-app/src/lib/full-history/full-history-copy.ts`
/// word for word (the loading line puts its two sentences on separate lines), except the `covered` status
/// line, the row title "Full History" and the accessory's own titles, which only iOS has; change both sides
/// together.
struct FullHistoryPresentation: Equatable {
    enum Action: Equatable { case load, reconnectTesla, addRatePlan }

    static let title = "Full History"
    static let reason =
        "\(Brand.name) is free, and loading years of Tesla data has a real cost, so it loads once you’re settled in."
    private static let teslaLine = "Your full history loads after you reconnect Tesla."

    /// One quiet line with the offer, the progress or the fix; empty when there is nothing to say.
    let statusLine: String
    /// Why the history loads once the site is settled in; only while locked.
    let reason: String?
    let action: Action?
    /// The accessory's second line: the percentage while the walk runs.
    let accessoryDetail: String
    /// The one-time finish sentence once the walk finished; nil otherwise. Whether this device still owes it
    /// is decided by `FullHistoryFinishNotice`.
    let doneNotice: String?

    /// `installed` is the site's install day ("yyyy-MM-dd"); the access's `historyStart` stands in without it.
    init(access: HistoryAccess, installed: String?) {
        accessoryDetail = access.state == .loading ? Self.progressDetail(access.progress) : ""
        reason = access.state == .locked ? Self.reason : nil
        doneNotice = access.state == .covered && access.completedAt != nil
            ? "All your history is loaded, back to \(Self.formatMonthYear(access.loadedBack ?? access.historyStart))."
            : nil
        switch access.state {
        case .available:
            let back = Self.formatMonthYear(installed ?? access.historyStart)
            statusLine = "Bring in your energy history back to \(back), so Savings and Payback cover every year. "
                + "It loads in the background and can take up to a day."
            action = .load
        case .loading:
            if access.blockedBy == .tesla {
                (statusLine, action) = (Self.teslaLine, .reconnectTesla)
            } else {
                statusLine = Self.loadingLine(access.progress)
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

    /// The percentage done, at least 1 once the walk has started.
    private static func percent(_ progress: Double) -> Int {
        max(1, Int((progress * 100).rounded()))
    }

    private static func progressDetail(_ progress: Double?) -> String {
        progress.map { "About \(percent($0))% done" } ?? ""
    }

    private static func loadingLine(_ progress: Double?) -> String {
        // One sentence per line, so a narrow row never leaves "a day." alone; the words match the web.
        guard let progress else { return "Loading history.\nThis can take up to a day." }
        return "Loading history, about \(percent(progress))% done.\nThis can take up to a day."
    }

    private static func lockedLine(_ access: HistoryAccess) -> (String, Action?) {
        if access.activeDays < access.daysNeeded {
            return (
                "Your full history loads once you’ve used \(Brand.name) on \(access.daysNeeded) days. "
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
