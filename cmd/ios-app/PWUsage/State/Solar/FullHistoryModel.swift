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
    /// How often a loading site is re-read. Every screen with the site shows the loading indicator (the tab
    /// accessory, or the Full History section where the accessory hides), so reading always serves one.
    static let pollInterval: Duration = .seconds(90)

    private let api: any FullHistoryAPI
    private let now: () -> Date
    private let calendar: Calendar
    private let poller: FullHistoryPoller
    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private var session: FullHistorySession?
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
        poller = FullHistoryPoller(sleep: sleep)
        self.defaults = defaults
    }

    /// Follow the selected site and record its activity, unless it was recorded a moment ago today.
    func activate(scope next: SolarForecastSiteScope) async {
        if let session, session.scope == next {
            guard session.needsActivity(at: now(), calendar: calendar) else { return }
        } else {
            end()
            session = FullHistorySession(scope: next)
        }
        await refresh()
    }

    /// Explicit refresh bypasses the activity throttle.
    func refresh() async {
        guard let session else { return }
        await read(session, activity: true)
    }

    func optIn() async {
        guard let session, !isOptingIn else { return }
        isOptingIn = true
        defer { if self.session === session { isOptingIn = false } }
        do {
            let answer = try await api.optInFullHistory(siteID: session.scope.siteID)
            guard self.session === session else { return }
            session.optedIn()
            settle(answer, in: session)
        } catch {
            guard self.session === session else { return }
            lastFailure = "opt-in: \(error)"
        }
    }

    func pollingSettled() async {
        await poller.settled()
    }

    /// The owner closed the finish notice, which it could only do after showing it.
    func dismissFinishNotice() {
        markFinishNoticeSeen()
        finishNotice = nil
    }

    /// The finish notice was shown: only now does this device stop owing it.
    func markFinishNoticeSeen() {
        guard let finishNotice, let scope = session?.scope else { return }
        defaults.set(finishNotice.completedAt, forKey: Self.doneSeenKey(scope.siteID))
    }

    /// Sign-out or a lost session: no site and nothing to show.
    func end() {
        poller.stop()
        session = nil
        access = nil
        isOptingIn = false
        finishNotice = nil
        lastFailure = nil
    }

    private func read(_ session: FullHistorySession, activity: Bool) async {
        let ticket = session.beginRead()
        let siteID = session.scope.siteID
        do {
            let answer = try await activity
                ? api.recordSiteActivity(siteID: siteID)
                : api.historyAccess(siteID: siteID)
            guard self.session === session else { return }
            if activity { session.recorded(at: now()) }
            guard session.accepts(ticket) else { return }
            session.commit(ticket)
            settle(answer, in: session)
        } catch {
            guard self.session === session, session.accepts(ticket) else { return }
            lastFailure = activity ? "activity: \(error)" : "read: \(error)"
        }
    }

    private func settle(_ answer: HistoryAccess?, in session: FullHistorySession) {
        if answer?.state == .loading {
            poller.start(interval: Self.pollInterval) { [weak self] in
                guard let self, self.session === session else { return false }
                await read(session, activity: false)
                return self.session === session && access?.state == .loading
            }
        } else {
            poller.stop()
        }
        let target = session.scope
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
}
