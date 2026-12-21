import Foundation
import Observation
import PWUsageCore

/// The selected site's full-history access, as the server reports it. Each activation tells the server
/// the site was used today; the server loads the history once the owner opts in, so the phone only
/// shows the state, sends the opt-in, and re-reads the state while it loads. The model owns that re-reading
/// itself, so it never depends on which screen is showing.
@MainActor
@Observable
final class FullHistoryModel {
    /// How long a successful activity record covers the same site on the same local day.
    private static let throttle: TimeInterval = 15 * 60
    /// How often a loading site is re-read. Every screen with the site shows the loading indicator (the tab
    /// accessory, or the Full History section where the accessory hides), so reading always serves one.
    static let pollInterval: Duration = .seconds(90)

    private let api: any FullHistoryAPI
    private let now: () -> Date
    private let calendar: Calendar
    private let sleep: @Sendable (Duration) async throws -> Void
    @ObservationIgnored private let defaults: UserDefaults
    private var scope: SolarForecastSiteScope?
    /// In memory only: a relaunch always calls.
    @ObservationIgnored private var lastRecorded: (scope: SolarForecastSiteScope, at: Date)?
    /// The one loop that re-reads a loading site; nil while the site is not loading.
    @ObservationIgnored private var pollTask: Task<Void, Never>?
    /// Bumped whenever the loop is replaced or stopped, so an ending loop clears only its own handle.
    @ObservationIgnored private var pollGeneration = 0
    private(set) var access: HistoryAccess?
    private(set) var isOptingIn = false
    /// The last failed call, for the Debug section; cleared by the next answer.
    private(set) var lastFailure: String?
    /// The finish notice this session owes or shows; cleared by `dismissFinishNotice`, a site change or sign-out.
    private(set) var finishNotice: FullHistoryFinishNotice?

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
            stopPolling()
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

    /// Waits for the current read loop to end; for tests.
    func pollingSettled() async {
        await pollTask?.value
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
        stopPolling()
        scope = nil
        access = nil
        lastRecorded = nil
        finishNotice = nil
        lastFailure = nil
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

    /// Takes the answer as the state and keeps the read loop running only while it loads. The finish notice is
    /// marked seen only when an owner shows it (`markFinishNoticeSeen`).
    private func settle(_ answer: HistoryAccess?, for target: SolarForecastSiteScope) {
        apply(answer, for: target)
        if answer?.state == .loading {
            startPolling(target)
        } else {
            stopPolling()
        }
    }

    /// While the state is `loading`, re-read it every `pollInterval` until it leaves loading, the site changes
    /// or the session ends. A failed read keeps the last state and tries again at the next tick.
    private func startPolling(_ target: SolarForecastSiteScope) {
        guard pollTask == nil else { return }
        pollGeneration += 1
        let generation = pollGeneration
        pollTask = Task { [weak self] in
            await self?.poll(target, generation: generation)
        }
    }

    private func poll(_ target: SolarForecastSiteScope, generation: Int) async {
        defer { if generation == pollGeneration { pollTask = nil } }
        while generation == pollGeneration, scope == target, access?.state == .loading {
            do { try await sleep(Self.pollInterval) } catch { return }
            guard generation == pollGeneration, scope == target else { return }
            do {
                let answer = try await api.historyAccess(siteID: target.siteID)
                guard generation == pollGeneration, scope == target else { return }
                apply(answer, for: target)
            } catch {
                // Keep the last state; the next tick reads again.
                lastFailure = "read: \(error)"
            }
        }
    }

    private func stopPolling() {
        pollTask?.cancel()
        pollTask = nil
        pollGeneration += 1
    }

    /// Takes the answer as the state and latches the finish notice this device is owed.
    private func apply(_ answer: HistoryAccess?, for target: SolarForecastSiteScope) {
        access = answer
        lastFailure = answer == nil ? "server sent no access" : nil
        guard let answer, let due = FullHistoryFinishNotice.due(
            for: answer, now: now(), seen: defaults.object(forKey: Self.doneSeenKey(target.siteID)) as? Date
        ) else { return }
        finishNotice = due
    }

    static func clearNotices(in defaults: UserDefaults) {
        for key in defaults.dictionaryRepresentation().keys
            where key.hasPrefix("fullHistory.doneSeen.") || key.hasPrefix("fullHistory.offerDismissed.") {
            defaults.removeObject(forKey: key)
        }
    }

    private static func doneSeenKey(_ siteID: String) -> String {
        "fullHistory.doneSeen.\(siteID)"
    }

    private func isRecent(_ date: Date) -> Bool {
        let current = now()
        return calendar.isDate(date, inSameDayAs: current) && current.timeIntervalSince(date) < Self.throttle
    }
}
