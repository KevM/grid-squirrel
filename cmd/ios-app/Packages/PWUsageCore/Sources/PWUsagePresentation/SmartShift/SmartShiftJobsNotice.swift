import PWUsageCore

/// What the Smart Shift screen says about the Jobs list itself, apart from the answer on the card.
enum SmartShiftJobsNotice: Equatable {
    case none
    /// The fetch failed and the saved list is showing.
    case offline
    /// The fetch failed and there is no saved list.
    case unavailable

    static let offlineMessage = "Showing saved jobs. Changes need a connection."
    static let unavailableTitle = "Can't load your jobs"
    static let unavailableDetail = "Check your connection and try again."

    static func from(_ state: JobsLoadState) -> SmartShiftJobsNotice {
        switch state {
        case .loading, .loaded: .none
        case .showingCached: .offline
        case .failed: .unavailable
        }
    }
}
