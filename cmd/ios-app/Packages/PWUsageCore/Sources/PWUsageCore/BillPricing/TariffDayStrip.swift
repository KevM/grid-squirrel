/// The editor and the saved timeline both draw one cell per half hour.
/// Keep the first matching window when a partial draft has overlapping boundaries.
public struct TariffDayStrip: Equatable, Sendable {
    public let slots: [TariffPeriodName?]

    public init(windows: [TimePeriodWindowInput]) {
        var cells = [TariffPeriodName?](repeating: nil, count: 48)
        for window in windows {
            let start = RateScheduleRules.slot(window.fromHour, window.fromMinute)
            let end = RateScheduleRules.slot(window.toHour, window.toMinute)
            let length = RateScheduleRules.duration(start, end)
            for offset in 0 ..< length {
                let slot = (start + offset) % cells.count
                if cells[slot] == nil { cells[slot] = window.touName }
            }
        }
        slots = cells
    }
}

extension TariffSeasonInput {
    /// The legend follows the first appearance of each tier, weekdays before weekends.
    public var legendRates: [TimePeriodWindowInput] {
        var seen: Set<TariffPeriodName> = []
        return (weekdayPeriods + weekendPeriods).filter { seen.insert($0.touName).inserted }
    }
}
