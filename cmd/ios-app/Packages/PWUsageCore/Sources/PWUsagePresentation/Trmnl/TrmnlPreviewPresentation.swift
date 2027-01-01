import Observation

/// The full-screen cover owns one rotation. Close and disappearance can race
/// with the initial turn, but only one of them should restore the phone.
@MainActor
@Observable
final class TrmnlPreviewPresentation {
    enum Phase: Equatable {
        case idle
        case entering
        case visible
        case closing
        case closed
    }

    private(set) var phase = Phase.idle
    private var wasPortrait = false
    private let enter: @MainActor () -> Bool
    private let settle: @MainActor () async -> Void
    private let restore: @MainActor (Bool) async -> Void

    init(
        enter: @escaping @MainActor () -> Bool,
        settle: @escaping @MainActor () async -> Void,
        restore: @escaping @MainActor (Bool) async -> Void
    ) {
        self.enter = enter
        self.settle = settle
        self.restore = restore
    }

    func open() async {
        guard phase == .idle, !Task.isCancelled else { return }
        phase = .entering
        wasPortrait = enter()
        if wasPortrait { await settle() }
        guard phase == .entering, !Task.isCancelled else { return }
        phase = .visible
    }

    /// Returns true only to the caller that owns dismissal.
    func close() async -> Bool {
        switch phase {
        case .idle:
            phase = .closed
            return true
        case .entering, .visible:
            phase = .closing
            await restore(wasPortrait)
            phase = .closed
            return true
        case .closing, .closed:
            return false
        }
    }
}
