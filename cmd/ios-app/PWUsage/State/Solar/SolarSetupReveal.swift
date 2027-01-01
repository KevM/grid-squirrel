/// Local presentation state for the server's reveal flag. Once a reveal is on
/// screen it stays visible until dismissed, even if another device saw it.
struct SolarSetupReveal {
    private enum State: Equatable {
        case idle
        case owed
        case acknowledging
        case retry
        case acknowledged
    }

    private var state = State.idle
    private var replaying = false

    var isVisible: Bool { state == .owed || replaying }

    mutating func update(owed: Bool, watching: Bool) {
        switch state {
        case .idle:
            if owed { state = .owed }
        case .owed:
            if !owed, !watching { state = .idle }
        case .acknowledging:
            break
        case .acknowledged, .retry:
            // A later true is a new reveal only after the server cleared the old one.
            if !owed { state = .idle }
        }
    }

    mutating func dismiss() -> Bool {
        replaying = false
        guard state == .owed else { return false }
        state = .acknowledging
        return true
    }

    mutating func takeRetry() -> Bool {
        guard state == .retry else { return false }
        state = .acknowledging
        return true
    }

    mutating func complete(succeeded: Bool) {
        guard state == .acknowledging else { return }
        state = succeeded ? .acknowledged : .retry
    }

    #if DEBUG
        mutating func replay() {
            replaying = true
        }
    #endif
}
