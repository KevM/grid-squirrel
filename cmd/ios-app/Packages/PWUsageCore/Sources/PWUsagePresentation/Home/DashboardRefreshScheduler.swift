import Foundation

/// Owns shared work for one dashboard. A caller can stop waiting without
/// cancelling the endpoint another screen needs.
@MainActor
final class DashboardRefreshScheduler {
    enum Endpoint { case today, bill, power, tariffs }

    private var requests: [Endpoint: Task<Void, Never>] = [:]
    enum FollowUp { case todayFlow, usualUse, planning, reminders, solarAnalysis }

    private var followUps: [FollowUp: Task<Void, Never>] = [:]
    private var pending: [FollowUp: @MainActor () async -> Void] = [:]
    private var session = 0
    private var raise: Task<Void, Never>?
    private var timerToken: UUID?
    private(set) var timer: Task<Void, Never>?
    private(set) var importsHistory = false
    private(set) var manualRefreshCount = 0
    private(set) var todayRequestsSent = 0
    private(set) var billAttempts = 0
    private var historyGeneration = 0
    private var billedHistory = 0

    var billPredatesHistory: Bool { billedHistory < historyGeneration }
    var summariesIdle: Bool {
        manualRefreshCount == 0 && requests[.today] == nil && requests[.bill] == nil && requests[.tariffs] == nil
    }

    deinit { timer?.cancel() }

    subscript(endpoint: Endpoint) -> Task<Void, Never>? { requests[endpoint] }

    /// What was already in flight when a caller began waiting for live power.
    struct Checkpoint {
        let history: Int
        let todayRequests: Int
        let billAttempts: Int
        let billInFlight: Bool
    }

    func checkpoint() -> Checkpoint {
        Checkpoint(history: historyGeneration, todayRequests: todayRequestsSent,
                   billAttempts: billAttempts, billInFlight: requests[.bill] != nil)
    }

    func historyAdvanced(since start: Checkpoint) -> Bool { historyGeneration > start.history }

    func alreadyRequestedBill(since start: Checkpoint) -> Bool {
        start.billInFlight || billAttempts > start.billAttempts
    }

    /// An ordinary refresh accepts any overlapping Today request. A pull needs
    /// an import unless another request already delivered changed history.
    func needsToday(since start: Checkpoint, forceImport: Bool, historyChanged: Bool) -> Bool {
        guard requests[.today] == nil else { return false }
        if forceImport { return !(historyAdvanced(since: start) && historyChanged) }
        return todayRequestsSent == start.todayRequests
    }

    func waitForNonImportingToday() async {
        let session = session
        while session == self.session, !importsHistory, let task = requests[.today] {
            await task.value
            if Task.isCancelled { return }
        }
    }

    func beginPull() { manualRefreshCount += 1 }
    func endPull() { manualRefreshCount -= 1 }
    func historyAdvanced() { historyGeneration += 1 }

    /// Retire the handle inside the task, before any waiter resumes. A cancelled
    /// transport may complete after a new session has reused the same endpoint.
    @discardableResult
    func start(
        _ endpoint: Endpoint, importingHistory: Bool = false,
        operation: @escaping @MainActor () async -> Void
    ) -> Task<Void, Never> {
        if let existing = requests[endpoint] { return existing }
        switch endpoint {
        case .today:
            importsHistory = importingHistory
        case .bill:
            billAttempts += 1
            billedHistory = historyGeneration
        case .power, .tariffs: break
        }
        let session = session
        let task = Task {
            guard self.session == session else { return }
            defer {
                if self.session == session {
                    requests[endpoint] = nil
                    if endpoint == .today { importsHistory = false }
                }
            }
            guard !Task.isCancelled else { return }
            if endpoint == .today { todayRequestsSent += 1 }
            await operation()
        }
        requests[endpoint] = task
        return task
    }

    func wait(for endpoint: Endpoint) async -> Bool {
        await requests[endpoint]?.value
        return !Task.isCancelled
    }

    /// A foreground refresh may be about to import history. Wait for it before
    /// pricing a bill, even when it has not yet started the Today request.
    func waitForPendingToday() async {
        let session = session
        await raise?.value
        guard session == self.session, !Task.isCancelled else { return }
        await requests[.today]?.value
    }

    @discardableResult
    func startRaise(_ refresh: @escaping @MainActor () async -> Void) -> Task<Void, Never> {
        let session = session
        let task = Task {
            guard self.session == session else { return }
            await refresh()
        }
        raise = task
        Task {
            await task.value
            if raise == task { raise = nil }
        }
        return task
    }

    /// Cache restoration and live responses can request the same work on one turn.
    /// Keep only the newest queued request. If a read has started, run one more pass
    /// with the latest inputs when it finishes, without starting a parallel read.
    @discardableResult
    func schedule(
        _ kind: FollowUp, operation: @escaping @MainActor () async -> Void
    ) -> Task<Void, Never> {
        pending[kind] = operation
        if let running = followUps[kind] { return running }
        let session = session
        let task = Task {
            defer {
                if session == self.session { followUps[kind] = nil }
            }
            while session == self.session, !Task.isCancelled,
                  let next = pending.removeValue(forKey: kind) {
                await next()
            }
        }
        followUps[kind] = task
        return task
    }

    /// A site switch keeps the foreground timer, but must not join old requests.
    func reset() {
        session += 1
        for work in followUps.values { work.cancel() }
        followUps.removeAll()
        pending.removeAll()
        for request in requests.values { request.cancel() }
        requests.removeAll()
        raise?.cancel()
        raise = nil
        importsHistory = false
        manualRefreshCount = 0
        todayRequestsSent = 0
        billAttempts = 0
        historyGeneration = 0
        billedHistory = 0
    }

    func startTimer(interval: Duration?, tick: @escaping @MainActor () async -> Bool) {
        guard timer == nil, let interval else { return }
        let token = UUID()
        timerToken = token
        timer = Task { [weak self] in
            defer {
                if self?.timerToken == token { self?.timer = nil }
            }
            while !Task.isCancelled {
                do { try await Task.sleep(for: interval) } catch { return }
                guard !Task.isCancelled, await tick() else { return }
            }
        }
    }

    func stopTimer() {
        timer?.cancel()
        timer = nil
        timerToken = nil
    }
}
