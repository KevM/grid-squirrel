import Foundation
import Observation
import PWUsageCore

/// The selected site's full-history access, as the server reports it. Each activation tells the server
/// the site was used today; the server loads the history once the owner opts in, so the phone only
/// shows the state and sends the opt-in.
@MainActor
@Observable
final class FullHistoryModel {
    /// How long a successful activity record covers the same site on the same local day.
    private static let throttle: TimeInterval = 15 * 60

    private let api: any FullHistoryAPI
    private let now: () -> Date
    private let calendar: Calendar
    private var scope: SolarForecastSiteScope?
    /// In memory only: a relaunch always calls.
    @ObservationIgnored private var lastRecorded: (scope: SolarForecastSiteScope, at: Date)?
    private(set) var access: HistoryAccess?
    private(set) var isOptingIn = false

    init(
        api: any FullHistoryAPI, now: @escaping () -> Date = Date.init, calendar: Calendar = .current
    ) {
        self.api = api
        self.now = now
        self.calendar = calendar
    }

    /// Follow the selected site and record its activity, unless it was recorded a moment ago today.
    func activate(scope next: SolarForecastSiteScope) async {
        if next != scope {
            scope = next
            access = nil
            lastRecorded = nil
        } else if let last = lastRecorded, last.scope == next, isRecent(last.at) {
            return
        }
        await record(next)
    }

    /// Record activity for the current site now, for example after Tesla was reconnected.
    func refresh() async {
        guard let scope else { return }
        await record(scope)
    }

    /// The owner chose to load the full history; the answer is the new state.
    func optIn() async {
        guard let scope, !isOptingIn else { return }
        isOptingIn = true
        defer { isOptingIn = false }
        do {
            let answer = try await api.optInFullHistory(siteID: scope.siteID)
            guard self.scope == scope else { return }
            access = answer
        } catch {
            // A failed call keeps the last state.
        }
    }

    /// Sign-out or a lost session: no site and nothing to show.
    func end() {
        scope = nil
        access = nil
        lastRecorded = nil
    }

    private func record(_ target: SolarForecastSiteScope) async {
        do {
            let answer = try await api.recordSiteActivity(siteID: target.siteID)
            guard scope == target else { return }
            access = answer
            lastRecorded = (target, now())
        } catch {
            // A failed call keeps the last state.
        }
    }

    private func isRecent(_ date: Date) -> Bool {
        let current = now()
        return calendar.isDate(date, inSameDayAs: current) && current.timeIntervalSince(date) < Self.throttle
    }
}
