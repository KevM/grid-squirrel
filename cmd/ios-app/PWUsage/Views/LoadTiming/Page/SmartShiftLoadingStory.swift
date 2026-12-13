import Foundation

/// What the loading page says while Smart Shift waits for its first answer: the Home card's Smart Shift lines in
/// turn, then, once the wait passes Home's slow mark, that it is taking longer and how to try again.
struct SmartShiftLoadingStory: Equatable {
    let isSlow: Bool
    let line: String
    /// Shown under the line once the wait is slow.
    let hint: String?

    init(since: Date, now: Date) {
        let phase = HomeCardPhase.waiting(isSlow: now.timeIntervalSince(since) >= HomeLoadingPresentation.slowAfter)
        isSlow = phase == .waiting(isSlow: true)
        line = HomeLoadingPresentation.line(for: .smartShift, phase: phase, now: now)
        hint = isSlow ? HomeLoadingPresentation.retryHint : nil
    }
}
