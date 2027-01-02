import Foundation
import Observation
import PWUsageCore

/// Reads the first bytes of a calendar feed.
protocol CalendarFeedFetching: Sendable {
    /// Throws on a transport error or a non-2xx answer.
    func prefix(of url: URL, maxBytes: Int) async throws -> Data
}

/// Checks a pasted calendar link on the phone: the server's rules first, then a peek at the feed.
/// Only the latest link's result is shown.
@MainActor
@Observable
final class CalendarLinkChecker {
    enum State: Equatable {
        case idle
        case checking
        case valid(URL)
        case problem(CalendarLinkProblem)
    }

    private(set) var state = State.idle {
        didSet { if state != oldValue { onStateChange?(state) } }
    }

    // Public Google feeds can pass the iCal check even when they only show busy times.
    private(set) var isPublicGoogleLink = false

    private static func isPublicGoogleFeed(_ text: String) -> Bool {
        guard case .success(let url) = CalendarLinkRules.normalize(text),
              url.host()?.lowercased() == "calendar.google.com" else { return false }
        let path = url.path().lowercased().split(separator: "/")
        return path.count == 5 && path.starts(with: ["calendar", "ical"]) && path[3] == "public"
    }

    /// Test hook: every state the checker shows, in order.
    @ObservationIgnored var onStateChange: ((State) -> Void)?

    @ObservationIgnored private let fetcher: any CalendarFeedFetching
    @ObservationIgnored private let debounce: @Sendable () async throws -> Void
    @ObservationIgnored private(set) var task: Task<Void, Never>?
    @ObservationIgnored private var generation = 0
    @ObservationIgnored private var lastText = ""

    init(
        fetcher: any CalendarFeedFetching,
        debounce: @escaping @Sendable () async throws -> Void = { try await Task.sleep(for: .milliseconds(500)) }
    ) {
        self.fetcher = fetcher
        self.debounce = debounce
    }

    func linkChanged(_ text: String) {
        lastText = text
        isPublicGoogleLink = Self.isPublicGoogleFeed(text)
        task?.cancel()
        generation += 1
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            state = .idle
            task = nil
            return
        }
        // Drop any earlier verdict at once: Add must never see a check meant for older text.
        state = .checking
        let current = generation
        let fetcher = fetcher
        let debounce = debounce
        task = Task { [weak self] in
            do { try await debounce() } catch { return }
            guard let self, current == generation else { return }
            switch CalendarLinkRules.normalize(text) {
            case .failure(let problem):
                state = .problem(problem)
            case .success(let url):
                let result: State
                do {
                    let prefix = try await fetcher.prefix(of: url, maxBytes: CalendarLinkRules.maxPrefixBytes)
                    result = CalendarLinkRules.isCalendar(prefix) ? .valid(url) : .problem(.notCalendar)
                } catch {
                    result = .problem(.unreachable)
                }
                guard current == generation, !Task.isCancelled else { return }
                state = result
            }
        }
    }

    func retry() { linkChanged(lastText) }

    /// A text edit can reach the form before its change handler starts the next check.
    func canAdd(_ text: String, isSaving: Bool) -> Bool {
        guard !isSaving, text == lastText, case .valid = state else { return false }
        return true
    }
}
