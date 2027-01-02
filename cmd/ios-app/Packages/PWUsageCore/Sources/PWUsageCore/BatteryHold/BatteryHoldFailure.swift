public enum BatteryHoldFailure: Equatable, Sendable {
    case startsPaused
    case reserveSyncPending, needsReauthentication, needsChoice, noStateOfCharge, noActiveHold, unavailable
}
