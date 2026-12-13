import Foundation

/// One 5-minute slot of the day chart. Series are average kW over the slot (Wh × 12 / 1000).
public struct DayChartPoint: Equatable, Sendable {
    public let time: Date
    public let solarKw: Double?
    public let loadKw: Double?
    public let gridKw: Double?
    public let batteryKw: Double?
    /// The part of load that solar covers, `min(solar, load)`; nil when either is missing.
    public let solarCoveredKw: Double?
    /// Battery state of charge in percent (`0 ... 100`), when recorded for this slot.
    public let batterySoc: Double?
}

/// One validated battery state-of-charge reading for the SoC chart below the power plot.
public struct DayChartSocPoint: Equatable, Sendable {
    public let time: Date
    public let percent: Double

    public init(time: Date, percent: Double) {
        self.time = time
        self.percent = percent
    }
}

/// A forecast point at an interval's midpoint (Open-Meteo values are hourly means), clipped into the day.
public struct DayChartForecastPoint: Equatable, Sendable {
    public let time: Date
    public let powerKw: Double
}

/// A future day's expected totals: forecast solar kWh, and household use kWh when a pattern exists.
public struct DayChartExpectedTotals: Equatable, Sendable {
    public let solarKwh: Double
    public let useKwh: Double?

    public init(solarKwh: Double, useKwh: Double?) {
        self.solarKwh = solarKwh
        self.useKwh = useKwh
    }
}

/// What a drag over the chart picks: the snapped slot time, its readings when the slot has any,
/// the solar forecast at that time when one covers it, and the battery level there when known.
public struct DayChartSelection: Equatable, Sendable {
    public let time: Date
    /// Nil past the last reading, where only the forecast exists.
    public let point: DayChartPoint?
    public let forecastKw: Double?
    /// Battery state of charge (%) at or near `time`, nil past the last reading or when SoC is absent.
    public let batterySoc: Double?

    public init(time: Date, point: DayChartPoint?, forecastKw: Double?, batterySoc: Double? = nil) {
        self.time = time
        self.point = point
        self.forecastKw = forecastKw
        self.batterySoc = batterySoc
    }
}

/// The presentation model behind the day energy chart. Pure: the views render it, nothing here
/// fetches or formats text.
public struct DayChartModel: Equatable, Sendable {
    private static let slotSeconds: TimeInterval = 300
    private static let headroom = 1.1

    public let dayStart: Date
    public let axisEnd: Date
    /// One per slot from the start of the day through the last slot with any reading.
    public let points: [DayChartPoint]
    /// Empty unless the day is today and forecast intervals overlap it; never past `axisEnd`.
    public let forecast: [DayChartForecastPoint]
    /// Expected household use from the usual pattern, one point per slot midpoint; future days only.
    public let expectedUse: [DayChartForecastPoint]
    /// Set only for future days.
    public let expectedTotals: DayChartExpectedTotals?
    /// Set only when the day is today.
    public let now: Date?
    public let yDomain: ClosedRange<Double>
    public let totals: DayEnergyTotals
    public let isFuture: Bool

    public var hasReadings: Bool { !points.isEmpty }
    public var hasBatterySoc: Bool { points.contains { $0.batterySoc != nil } }

    public init(day: EnergyFlowDay, forecast intervals: [SolarForecastInterval], now: Date, timeZone: TimeZone) {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let dayStart = day.dayStart
        let dayEnd = calendar.date(byAdding: .day, value: 1, to: dayStart) ?? dayStart.addingTimeInterval(86_400)
        let isToday = now >= dayStart && now < dayEnd
        let slotCount = Int((dayEnd.timeIntervalSince(dayStart) / Self.slotSeconds).rounded())

        let points = Self.points(day, slotCount: slotCount, dayStart: dayStart)
        let axisEnd = isToday
            ? Self.todayAxisEnd(now: now, intervals: intervals, dayStart: dayStart, dayEnd: dayEnd)
            : dayEnd
        let forecast = isToday
            ? Self.forecast(intervals, dayStart: dayStart, dayEnd: dayEnd).filter { $0.time <= axisEnd }
            : []

        self.dayStart = dayStart
        self.points = points
        self.forecast = forecast
        self.expectedUse = []
        self.expectedTotals = nil
        self.isFuture = false
        self.now = isToday ? now : nil
        self.totals = DayEnergyTotals.sum(day)
        self.axisEnd = axisEnd
        self.yDomain = Self.yDomain(points: points, forecast: forecast)
    }

    /// A day with no readings yet: the forecast over the whole day, the household's usual use from
    /// `context`, and the expected totals. With `usualDailyUseKwh` (the Home card's figure), the use total
    /// is that figure and the pattern's shape scales to match, so the day and the week tell one story.
    public init(
        futureDayStart dayStart: Date, forecast intervals: [SolarForecastInterval],
        usualUse context: LoadTimingForecastEstimator.PlanningContext?, usualDailyUseKwh: Double? = nil,
        timeZone: TimeZone
    ) {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let dayEnd = calendar.date(byAdding: .day, value: 1, to: dayStart) ?? dayStart.addingTimeInterval(86_400)
        let forecast = Self.forecast(intervals, dayStart: dayStart, dayEnd: dayEnd)
        let pattern = Self.expectedUse(context, dayStart: dayStart, dayEnd: dayEnd, calendar: calendar)
        let patternKwh = pattern.reduce(0) { $0 + $1.powerKw * Self.patternSlotHours }
        let usual = usualDailyUseKwh.flatMap { $0 > 0 ? $0 : nil }
        let expectedUse = if let usual, patternKwh > 0 {
            pattern.map { DayChartForecastPoint(time: $0.time, powerKw: $0.powerKw * usual / patternKwh) }
        } else {
            pattern
        }

        self.dayStart = dayStart
        self.axisEnd = dayEnd
        self.points = []
        self.forecast = forecast
        self.expectedUse = expectedUse
        self.expectedTotals = DayChartExpectedTotals(
            solarKwh: Self.solarKwh(intervals, dayStart: dayStart, dayEnd: dayEnd),
            useKwh: usual ?? (pattern.isEmpty ? nil : patternKwh)
        )
        self.isFuture = true
        self.now = nil
        self.totals = DayEnergyTotals(
            solarWh: 0, loadWh: 0, importWh: 0, exportWh: 0, chargeWh: 0, dischargeWh: 0
        )
        self.yDomain = Self.yDomain(points: [], forecast: forecast + expectedUse)
    }

    /// The point for the slot nearest `time`, ties going to the later slot; nil outside `points`.
    public func point(nearest time: Date) -> DayChartPoint? {
        let slot = Int((time.timeIntervalSince(dayStart) / Self.slotSeconds + 0.5).rounded(.down))
        guard points.indices.contains(slot) else { return nil }
        return points[slot]
    }

    /// The Y domain for a subset of visible series (and optionally the solar forecast), with 10% headroom.
    public func yDomain(for visibleSeries: Set<DayChartSeries>, includeForecast: Bool = true) -> ClosedRange<Double> {
        let seriesValues = points.flatMap { point in
            visibleSeries.compactMap { $0.kilowatts(point) }
        }
        let forecastValues = includeForecast ? forecast.map(\.powerKw) : []
        // A future day's expected use draws with Home, so it scales with that series.
        let expectedValues = visibleSeries.contains(.usage) ? expectedUse.map(\.powerKw) : []
        let values = seriesValues + forecastValues + expectedValues
        let lower = min(0, values.min() ?? 0)
        let upper = max(1, values.max() ?? 1) * Self.headroom
        return lower ... upper
    }

    /// Validated battery SoC readings split into continuous runs; gaps longer than `maxGap` break the line.
    public func socRuns(maxGap: TimeInterval = 7200) -> [[DayChartSocPoint]] {
        var runs: [[DayChartSocPoint]] = []
        var current: [DayChartSocPoint] = []
        for point in points {
            guard let percent = point.batterySoc else { continue }
            if let previous = current.last, point.time.timeIntervalSince(previous.time) > maxGap {
                runs.append(current)
                current = []
            }
            current.append(DayChartSocPoint(time: point.time, percent: percent))
        }
        if !current.isEmpty { runs.append(current) }
        return runs
    }

    /// The selection for a drag at `time`, snapped to the nearest slot and clamped to the axis, so a
    /// drag past now still reads the forecast.
    public func selection(at time: Date) -> DayChartSelection {
        let clamped = min(max(time, dayStart), axisEnd)
        let slot = Int((clamped.timeIntervalSince(dayStart) / Self.slotSeconds + 0.5).rounded(.down))
        let snapped = min(dayStart.addingTimeInterval(Double(slot) * Self.slotSeconds), axisEnd)
        let forecastKw = interpolatedForecastKw(at: snapped)
        let point = points.indices.contains(slot) ? points[slot] : nil
        let batterySoc = point.flatMap { $0.batterySoc ?? nearestBatterySoc(to: slot, maxOffset: 3) }
        return DayChartSelection(time: snapped, point: point, forecastKw: forecastKw, batterySoc: batterySoc)
    }

    /// Looks within `maxOffset` slots (15 min by default) so scrubbing between sparse SoC readings still reads one.
    private func nearestBatterySoc(to slot: Int, maxOffset: Int) -> Double? {
        for offset in 1 ... maxOffset {
            if points.indices.contains(slot - offset), let soc = points[slot - offset].batterySoc {
                return soc
            }
            if points.indices.contains(slot + offset), let soc = points[slot + offset].batterySoc {
                return soc
            }
        }
        return nil
    }

    /// The drawn forecast line's value at `time`: linear between neighbouring points, nil outside them.
    private func interpolatedForecastKw(at time: Date) -> Double? {
        guard let first = forecast.first, let last = forecast.last, time >= first.time, time <= last.time else {
            return nil
        }
        guard let after = forecast.first(where: { $0.time >= time }) else { return nil }
        guard let before = forecast.last(where: { $0.time <= time }), before.time < after.time else {
            return after.powerKw
        }
        let fraction = time.timeIntervalSince(before.time) / after.time.timeIntervalSince(before.time)
        return before.powerKw + (after.powerKw - before.powerKw) * fraction
    }

    private static let patternSlotMinutes = 30
    private static var patternSlotHours: Double { Double(patternSlotMinutes) / 60 }

    /// One point per real half-hour step of the day (46 or 50 on a DST day), looked up by the step's
    /// local clock time, so times stay unique and the repeated fall hour reuses its slot.
    private static func expectedUse(
        _ context: LoadTimingForecastEstimator.PlanningContext?, dayStart: Date, dayEnd: Date, calendar: Calendar
    ) -> [DayChartForecastPoint] {
        let homeKwByMinute = (context?.slots ?? []).reduce(into: [Int: Double]()) { result, slot in
            if let homeKw = slot.homeKw { result[slot.localMinute] = homeKw }
        }
        guard !homeKwByMinute.isEmpty else { return [] }
        let step = Double(patternSlotMinutes) * 60
        var points: [DayChartForecastPoint] = []
        var start = dayStart
        while start < dayEnd {
            let parts = calendar.dateComponents([.hour, .minute], from: start)
            let minute = (parts.hour ?? 0) * 60 + (parts.minute ?? 0)
            if let homeKw = homeKwByMinute[minute] {
                points.append(DayChartForecastPoint(time: start.addingTimeInterval(step / 2), powerKw: homeKw))
            }
            start = start.addingTimeInterval(step)
        }
        return points
    }

    private static func solarKwh(_ intervals: [SolarForecastInterval], dayStart: Date, dayEnd: Date) -> Double {
        intervals.reduce(0) { total, interval in
            let start = max(interval.periodStart, dayStart)
            let end = min(interval.periodEnd, dayEnd)
            return end > start ? total + interval.powerKw * end.timeIntervalSince(start) / 3600 : total
        }
    }

    private static func points(_ day: EnergyFlowDay, slotCount: Int, dayStart: Date) -> [DayChartPoint] {
        let series = [day.solarWh, day.loadWh, day.gridWh, day.batteryWh]
        guard let lastReading = (0 ..< slotCount).last(where: { slot in
            series.contains { slot < $0.count && $0[slot] != nil }
        }) else { return [] }
        return (0 ... lastReading).map { slot in
            let solar = kilowatts(day.solarWh, slot)
            let load = kilowatts(day.loadWh, slot)
            return DayChartPoint(
                time: dayStart.addingTimeInterval(Double(slot) * slotSeconds),
                solarKw: solar,
                loadKw: load,
                gridKw: kilowatts(day.gridWh, slot),
                batteryKw: kilowatts(day.batteryWh, slot),
                solarCoveredKw: solar.flatMap { solar in load.map { min(solar, $0) } },
                batterySoc: stateOfCharge(day.batterySoc, slot)
            )
        }
    }

    private static func kilowatts(_ series: [Float?], _ slot: Int) -> Double? {
        guard slot < series.count, let wattHours = series[slot] else { return nil }
        return Double(wattHours) * 12 / 1000
    }

    private static func stateOfCharge(_ series: [Float?], _ slot: Int) -> Double? {
        guard slot < series.count, let percent = series[slot], percent.isFinite, (0 ... 100).contains(percent) else {
            return nil
        }
        return Double(percent)
    }

    private static func forecast(
        _ intervals: [SolarForecastInterval], dayStart: Date, dayEnd: Date
    ) -> [DayChartForecastPoint] {
        intervals
            .filter { $0.periodStart < dayEnd && $0.periodEnd > dayStart }
            .map { interval in
                let midpoint = interval.periodStart.addingTimeInterval(
                    interval.periodEnd.timeIntervalSince(interval.periodStart) / 2
                )
                return DayChartForecastPoint(time: min(max(midpoint, dayStart), dayEnd), powerKw: interval.powerKw)
            }
    }

    /// Today runs until the last productive forecast interval ends, or now if that is later.
    private static func todayAxisEnd(
        now: Date, intervals: [SolarForecastInterval], dayStart: Date, dayEnd: Date
    ) -> Date {
        let lastProductiveEnd = intervals
            .filter { $0.powerKw > 0 && $0.periodStart < dayEnd && $0.periodEnd > dayStart }
            .map { min($0.periodEnd, dayEnd) }
            .max()
        return min(dayEnd, max(now, lastProductiveEnd ?? now))
    }

    private static func yDomain(points: [DayChartPoint], forecast: [DayChartForecastPoint]) -> ClosedRange<Double> {
        let series = points.flatMap { [$0.solarKw, $0.loadKw, $0.gridKw, $0.batteryKw] }
        let values = series.compactMap(\.self) + forecast.map(\.powerKw)
        let lower = min(0, values.min() ?? 0)
        let upper = max(1, values.max() ?? 1) * headroom
        return lower ... upper
    }
}
