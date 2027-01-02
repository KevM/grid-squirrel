import Foundation

extension DashboardEndpointState {
    /// Restoring a snapshot never counts as a network attempt.
    mutating func restore(_ value: Response, savedAt date: Date) {
        response = value
        lastSuccess = date
        isRestored = true
    }

    /// Only a loading card bypasses cadence. Failures wait for a pull or a regular poll.
    var awaitsFetch: Bool { freshReadingWait?.hasFailed == false }

    /// A visible reading ages from the later of fetch and departure. A held reading
    /// was never shown, so a quick return cannot make it eligible for display.
    mutating func assessFreshness(at date: Date, seenUntil: Date?) {
        if freshReadingWait == nil, response != nil, let lastSuccess {
            let visibleThrough = max(lastSuccess, seenUntil ?? lastSuccess)
            if date.timeIntervalSince(visibleThrough) <= 15 * 60 { return }
        }
        beginWaiting(at: date)
    }

    /// Returning during a load preserves the original start of the slow-loading notice.
    mutating func beginWaiting(at date: Date) {
        guard !awaitsFetch else { return }
        freshReadingWait = FreshReadingWait(since: date)
    }

    mutating func retryIfFailed(at date: Date) {
        guard freshReadingWait?.hasFailed == true else { return }
        beginWaiting(at: date)
    }

    /// Offline Home can show a saved value of any age once access is verified.
    mutating func settleOffline(at date: Date) {
        freshReadingWait = response == nil ? FreshReadingWait(since: date, hasFailed: true) : nil
    }
}
