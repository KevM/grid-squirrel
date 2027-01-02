enum BatteryReserveSummary {
    enum Row { case backup, temporary }

    case setup(SetupReserveCache.Status)
    case original(Int)

    var rows: [Row] {
        switch self {
        case .setup: [.backup, .temporary]
        case .original: [.temporary, .backup]
        }
    }
}
