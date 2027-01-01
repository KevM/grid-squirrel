import PWUsageCore

/// Confirmed server state the dashboard reports, for the selected site.
enum BatteryHoldConfirmation {
    /// A database read of the site's hold status.
    case refreshed(BatteryHoldResponse)
    /// The person confirmed a start in this app and the server accepted it.
    case started(BatteryHold)
    /// The server accepted this app's stop and restored the original reserve.
    case stopped(holdID: Int)
}
