import Foundation
import PWUsageCore

/// Whether the energy history on this phone reaches back far enough to call its savings
/// "Lifetime". Savings and payback count only the days the server has stored, and until the owner loads
/// the full history that is about a year, so until the server has loaded it the figure is named for what
/// it covers and payback waits rather than counting the missing years as no savings.
enum SavingsHistoryCoverage: Equatable, Sendable {
    /// Every day the site has is stored, or there is no history to load (demo).
    case complete
    /// The full history is loading.
    case loading(since: Date)
    /// The full history is not loading. `line` is the quiet line that says why or what is next (nil when
    /// there is nothing to say); `action` is how the owner can move it along.
    case partial(since: Date, line: String?, action: FullHistoryPresentation.Action?)
    case server(since: Date, coverage: SolarAnalysisSnapshot.HistoryCoverage)

    init(snapshot: SolarAnalysisSnapshot) {
        guard let since = snapshot.savings?.firstStoredDay, snapshot.historyCoverage != .complete else {
            self = .complete
            return
        }
        self = .server(since: since, coverage: snapshot.historyCoverage ?? .partial)
    }

    init(firstStoredDay: Date?, fullHistory: HistoryAccess?) {
        guard let firstStoredDay, let fullHistory, fullHistory.state != .covered else {
            self = .complete
            return
        }
        let presentation = FullHistoryPresentation(access: fullHistory, installed: nil)
        switch fullHistory.state {
        case .loading where presentation.action == nil:
            self = .loading(since: firstStoredDay)
        case .available:
            self = .partial(since: firstStoredDay, line: nil, action: .load)
        case .loading, .locked, .covered:
            self = .partial(
                since: firstStoredDay,
                line: presentation.statusLine.isEmpty ? nil : presentation.statusLine,
                action: presentation.action)
        }
    }

    /// "Lifetime", or "Since Nov 18, 2025" while older days are missing.
    func lifetimeTitle(timeZone: TimeZone) -> String {
        guard let since else { return "Lifetime" }
        return "Since \(since.formatted(Date.FormatStyle(date: .abbreviated, time: .omitted, timeZone: timeZone)))"
    }

    var note: String? {
        switch self {
        case .complete:
            nil
        case .loading:
            "Your full history is loading, so this covers only the days loaded so far."
        case .partial(_, _, action: .load):
            "This covers only part of your history. Load your full history to see your lifetime."
        case .partial(_, let line, _):
            line
        case .server(_, .loading):
            "Your full history is still filling in. Savings include the days available so far."
        case .server(_, .reconnect):
            "Reconnect Tesla to fill in your full history."
        case .server:
            "Savings start with the earliest available energy history."
        }
    }

    var action: FullHistoryPresentation.Action? {
        if case .partial(_, _, let action) = self { return action }
        if case .server(_, .reconnect) = self { return .reconnectTesla }
        return nil
    }

    var actionTitle: String? {
        switch action {
        case .load: "Load History"
        case .reconnectTesla: "Reconnect Tesla"
        case .addRatePlan: "Add Rate Plan"
        case nil: nil
        }
    }

    /// Payback adds up stored cycles against the whole system cost, so a missing year reads as no
    /// savings and pushes the paid-off date out. Wait while days from before the stored history
    /// can still load; once nothing more can, show what there is.
    func holdsPayback(costs: SystemCostsDTO?, timeZone: TimeZone) -> Bool {
        guard let since, self == .loading(since: since) || self == .server(since: since, coverage: .loading)
            || canStillLoad else { return false }
        let installs = [costs?.solar?.installDate ?? costs?.siteInstalled, costs?.powerwall?.installDate]
            .compactMap { $0.flatMap { RatePlanTimelineFormatting.parseYMD($0, in: timeZone) } }
        guard let earliest = installs.min() else { return true }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        return calendar.startOfDay(for: earliest) < since
    }

    var paybackNote: String? {
        switch self {
        case .complete: nil
        case .server(_, .loading):
            "Payback appears once your full history finishes filling in."
        case .server(_, .reconnect):
            "Payback needs your history back to install. Reconnect Tesla to fill it in."
        case .server:
            nil
        case .loading:
            "Payback appears once your full history finishes loading, so it counts every year since install."
        case .partial(_, _, action: .load):
            "Payback needs your history back to install. Load your full history to see it."
        case .partial(_, let line?, _):
            "Payback needs your history back to install. \(line)"
        case .partial:
            nil
        }
    }

    /// Whether days from before the stored history may still arrive.
    private var canStillLoad: Bool {
        if case .partial(_, let line, let action) = self { return line != nil || action != nil }
        return action != nil
    }

    private var since: Date? {
        switch self {
        case .complete: nil
        case .loading(let since), .partial(let since, _, _), .server(let since, _): since
        }
    }
}
