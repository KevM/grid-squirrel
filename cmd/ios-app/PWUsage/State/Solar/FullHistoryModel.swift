import Foundation
import Observation
import PWUsageCore

/// The selected site's full-history access, as the server reports it. Each activation tells the server
/// the site was used today; the server loads the history once the owner opts in, so the phone only
/// shows the state, sends the opt-in, and re-reads the state while it loads.
@MainActor
@Observable
final class FullHistoryModel {
    /// How long a successful activity record covers the same site on the same local day.
    private static let throttle: TimeInterval = 15 * 60
    /// How often a loading site is re-read while a loading indicator is on screen.
    static let pollInterval: Duration = .seconds(90)

    private let api: any FullHistoryAPI
    private let now: () -> Date
    private let calendar: Calendar
    private let sleep: @Sendable (Duration) async throws -> Void
    @ObservationIgnored private let defaults: UserDefaults
    private var scope: SolarForecastSiteScope?
    /// In memory only: a relaunch always calls.
    @ObservationIgnored private var lastRecorded: (scope: SolarForecastSiteScope, at: Date)?
    /// One watch at a time, so the Solar System row and the tab accessory share one loop.
    @ObservationIgnored private var isWatching = false
    private(set) var access: HistoryAccess?
    private(set) var isOptingIn = false
    /// The last failed call, for the Debug section; cleared by the next answer.
    private(set) var lastFailure: String?
    /// The finish notice this session owes or shows; cleared by `dismissFinishNotice`, a site change or sign-out.
    private(set) var finishNotice: FullHistoryFinishNotice?
    /// Counts the ends of watches. Owners key their `.task` on `watchKey`, so a still-visible owner restarts
    /// when the watch it was not running ends, and can take the watch over.
    private(set) var watchEnds = 0

    init(
        api: any FullHistoryAPI,
        now: @escaping () -> Date = Date.init,
        calendar: Calendar = .current,
        sleep: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) },
        defaults: UserDefaults = .standard
    ) {
        self.api = api
        self.now = now
        self.calendar = calendar
        self.sleep = sleep
        self.defaults = defaults
    }

    /// Follow the selected site and record its activity, unless it was recorded a moment ago today.
    func activate(scope next: SolarForecastSiteScope) async {
        if next != scope {
            scope = next
            access = nil
            lastRecorded = nil
            finishNotice = nil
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
            settle(answer, for: scope)
        } catch {
            // A failed call keeps the last state.
            lastFailure = "opt-in: \(error)"
        }
    }

    /// The identity an owner's `.task` runs under: the site, whether it loads, and the watch ends so far.
    var watchKey: String {
        "\(scope?.siteID ?? "")|\(access?.state == .loading)|\(watchEnds)"
    }

    /// While the state is `loading`, re-read it every `pollInterval` until it leaves loading, the site changes,
    /// or the caller is cancelled (SwiftUI cancels a `.task` when its view disappears). A failed read keeps the
    /// last state and tries again at the next tick. One watch runs at a time; when it ends, `watchKey` changes
    /// so another owner that is still on screen starts one.
    func watch() async {
        guard !isWatching, let watched = scope, access?.state == .loading else { return }
        isWatching = true
        defer {
            isWatching = false
            watchEnds += 1
        }
        while access?.state == .loading {
            do { try await sleep(Self.pollInterval) } catch { return }
            guard scope == watched, !Task.isCancelled else { return }
            do {
                let answer = try await api.historyAccess(siteID: watched.siteID)
                guard scope == watched else { return }
                settle(answer, for: watched)
            } catch {
                // Keep the last state; the next tick reads again.
            }
        }
    }

    /// The owner closed the finish notice, which it could only do after showing it.
    func dismissFinishNotice() {
        markFinishNoticeSeen()
        finishNotice = nil
    }

    /// The finish notice was shown: only now does this device stop owing it.
    func markFinishNoticeSeen() {
        guard let finishNotice, let scope else { return }
        defaults.set(finishNotice.completedAt, forKey: Self.doneSeenKey(scope.siteID))
    }

    /// Sign-out or a lost session: no site and nothing to show.
    func end() {
        scope = nil
        access = nil
        lastRecorded = nil
        finishNotice = nil
    }

    private func record(_ target: SolarForecastSiteScope) async {
        do {
            let answer = try await api.recordSiteActivity(siteID: target.siteID)
            guard scope == target else {
                lastFailure = "activity answer dropped: site changed"
                return
            }
            settle(answer, for: target)
            lastRecorded = (target, now())
        } catch {
            // A failed call keeps the last state.
            lastFailure = "activity: \(error)"
        }
    }

    /// Takes the answer as the state and latches the finish notice this device is owed. The notice is marked
    /// seen only when an owner shows it (`markFinishNoticeSeen`).
    private func settle(_ answer: HistoryAccess?, for target: SolarForecastSiteScope) {
        access = answer
        lastFailure = answer == nil ? "server sent no access" : nil
        guard let answer, let due = FullHistoryFinishNotice.due(
            for: answer, now: now(), seen: defaults.object(forKey: Self.doneSeenKey(target.siteID)) as? Date
        ) else { return }
        finishNotice = due
    }

    private static func doneSeenKey(_ siteID: String) -> String {
        "fullHistory.doneSeen.\(siteID)"
    }

    private func isRecent(_ date: Date) -> Bool {
        let current = now()
        return calendar.isDate(date, inSameDayAs: current) && current.timeIntervalSince(date) < Self.throttle
    }
}
