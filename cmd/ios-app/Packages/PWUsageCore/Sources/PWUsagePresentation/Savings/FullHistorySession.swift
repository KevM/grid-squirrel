import Foundation
import PWUsageCore

/// A selection has an identity even when a later sign-in selects the same account and site.
/// Activity and poll reads may overlap. A committed answer supersedes older reads, and
/// a successful opt-in supersedes every read started before the mutation completed.
@MainActor
final class FullHistorySession {
    let scope: SolarForecastSiteScope
    private var lastRecorded: Date?
    private var issued = 0
    private var accepted = 0

    init(scope: SolarForecastSiteScope) {
        self.scope = scope
    }

    func needsActivity(at now: Date, calendar: Calendar) -> Bool {
        guard let lastRecorded, calendar.isDate(lastRecorded, inSameDayAs: now) else { return true }
        return !(0 ..< 900).contains(now.timeIntervalSince(lastRecorded))
    }

    func recorded(at date: Date) {
        if let lastRecorded, lastRecorded > date { return }
        lastRecorded = date
    }

    func beginRead() -> Int {
        issued += 1
        return issued
    }

    func accepts(_ read: Int) -> Bool {
        read > accepted
    }

    func commit(_ read: Int) {
        accepted = read
    }

    func optedIn() {
        accepted = issued
    }
}
