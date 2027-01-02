extension BatteryHoldActivityLifecycle {
    enum Reconciliation: Equatable {
        case remove
        case wait
        case observe
        case retire
    }

    func reconciliation(authorized: Bool) -> Reconciliation {
        // An ended activity can still be visible on the Lock Screen.
        if !authorized, self != .dismissed { return .remove }
        switch self {
        case .pending: return .wait
        case .active, .stale: return .observe
        case .ended, .dismissed: return .retire
        }
    }
}
