import Foundation
import PWUsageCore

/// The one-time "your full history is loaded" notice: its sentence and the finish it announces.
struct FullHistoryFinishNotice: Equatable {
    /// A finish is announced only this long after it happened.
    static let window: TimeInterval = 30 * 24 * 60 * 60

    let text: String
    let completedAt: Date

    /// The notice this device still owes: the access is covered, the walk finished within the window, and
    /// this finish was not announced before (`seen` is the finish time last shown here).
    static func due(for access: HistoryAccess, now: Date, seen: Date?) -> FullHistoryFinishNotice? {
        guard let completedAt = access.completedAt,
              now.timeIntervalSince(completedAt) < window,
              completedAt != seen,
              let text = FullHistoryPresentation(access: access, installed: nil).doneNotice
        else { return nil }
        return FullHistoryFinishNotice(text: text, completedAt: completedAt)
    }
}
