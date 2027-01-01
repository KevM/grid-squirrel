extension SeasonDraft {
    /// Pricing cards follow tariff order, even when the first window starts off-peak.
    public var activePeriodTypes: [TariffPeriodName] {
        let windows = weekdayWindows + (sameScheduleAsWeekdays ? [] : weekendWindows)
        let present = Set(windows.map(\.touName))
        return TariffPeriodName.allCases.filter { present.contains($0) }
    }

    public func sampleWindow(for name: TariffPeriodName) -> DayPeriodDraft? {
        weekdayWindows.first { $0.touName == name } ?? weekendWindows.first { $0.touName == name }
    }

    public mutating func setPeriodType(at index: Int, to name: TariffPeriodName, isWeekday: Bool) {
        var windows = isWeekday ? weekdayWindows : weekendWindows
        guard windows.indices.contains(index) else { return }
        windows[index].touName = name
        assignWindows(windows, isWeekday: isWeekday)
    }

    /// Every occurrence of a tariff shares its price. Leave the other field alone while typing.
    public mutating func updateRate(_ name: TariffPeriodName, buy: String? = nil, sell: String? = nil) {
        func update(_ windows: inout [DayPeriodDraft]) {
            for index in windows.indices where windows[index].touName == name {
                if let buy { windows[index].buyRateText = buy }
                if let sell { windows[index].sellRateText = sell }
            }
        }
        update(&weekdayWindows)
        update(&weekendWindows)
    }

    public mutating func setSameScheduleAsWeekdays(_ enabled: Bool) {
        sameScheduleAsWeekdays = enabled
        if enabled { weekendWindows = Self.fresh(weekdayWindows) }
    }

    public mutating func copySchedule(from other: SeasonDraft) {
        weekdayWindows = Self.fresh(other.weekdayWindows)
        weekendWindows = Self.fresh(other.weekendWindows)
        sameScheduleAsWeekdays = other.sameScheduleAsWeekdays
    }

    private static func fresh(_ windows: [DayPeriodDraft]) -> [DayPeriodDraft] {
        windows.map {
            DayPeriodDraft(
                touName: $0.touName,
                startSlot: $0.startSlot,
                endSlot: $0.endSlot,
                buyRateText: $0.buyRateText,
                sellRateText: $0.sellRateText
            )
        }
    }
}

extension RatePlanDraft {
    /// Start an untouched season with the preceding schedule. Going back must preserve manual edits.
    public mutating func prepareNextSeason(after index: Int) -> Int? {
        guard seasons.indices.contains(index), seasons.indices.contains(index + 1) else { return nil }
        let next = index + 1
        if seasons[next].hasDefaultSchedule {
            let template = seasons[index]
            seasons[next].copySchedule(from: template)
        }
        return next
    }
}
