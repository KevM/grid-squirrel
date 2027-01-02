import Foundation
import Observation
import PWUsageCore

/// Keep the most recent answer visible during debounce. Cancelling a request also
/// invalidates its response if the underlying transport ignores cancellation.
@MainActor
@Observable
final class UtilitySearchModel {
    enum State: Equatable {
        case idle
        case results([String])
        case empty(query: String)
        case failed
    }

    private(set) var state: State = .idle
    private(set) var hasSearched = false
    var query = "" {
        didSet {
            if oldValue != query { schedule() }
        }
    }

    @ObservationIgnored private(set) var task: Task<Void, Never>?
    private let debounce: Duration
    private let search: @MainActor (String) async throws -> [String]

    init(debounce: Duration, search: @escaping @MainActor (String) async throws -> [String]) {
        self.debounce = debounce
        self.search = search
    }

    func cancel() {
        task?.cancel()
        task = nil
        state = .idle
    }

    private func schedule() {
        guard let request = UtilitySearchQuery(query) else {
            cancel()
            return
        }
        task?.cancel()
        task = Task { [weak self, debounce, search] in
            let answer: State
            do {
                try await Task.sleep(for: debounce)
                try Task.checkCancellation()
                let names = UtilitySearchQuery.uniqueNames(try await search(request.term))
                answer = names.isEmpty ? .empty(query: request.term) : .results(names)
            } catch is CancellationError {
                return
            } catch {
                answer = .failed
            }
            guard !Task.isCancelled else { return }
            self?.state = answer
            self?.hasSearched = true
        }
    }
}
