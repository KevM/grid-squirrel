#if canImport(FoundationEssentials)
    import FoundationEssentials
#else
    import Foundation
#endif

/// Display only. Daily driving already includes shared demand and the usual driving allowance.
public struct EvBatteryProjection: Sendable {
    public struct Day: Sendable {
        public let date: Date
        public let planned: Double
        public let withoutCharging: Double
        public let charging: Bool
        let plannedMargin: Double
        let drivingMargin: Double
    }

    public let current: Double
    public let floor: Double
    public let days: [Day]
    public var firstLowDay: Day? { days.first { $0.planned + $0.plannedMargin < floor } }
    public var firstLowDayWithoutCharging: Day? { days.first { $0.withoutCharging + $0.drivingMargin < floor } }

    public struct Window: Sendable {
        public let interval: DateInterval
        public let target: Double
        let wallKwh: Double
    }

    public let windows: [Window]
    public let needsChargingStop: Bool
    public let timeZone: TimeZone

    public init?(plan: EvVehicleChargePlan, efficiency: Double, now: Date, timeZoneID: String) {
        guard let zone = TimeZone(identifier: timeZoneID), plan.capacityKwh > 0,
              (0.5 ... 1).contains(efficiency), (0 ... 100).contains(plan.estimatedSoc.socPct),
              !plan.dailyTotals.isEmpty, plan.dailyTotals.allSatisfy({ $0.totalWallKwh >= 0 }) else { return nil }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let today = calendar.startOfDay(for: now)
        let key = Date.ISO8601FormatStyle(timeZone: zone).year().month().day()
        // The server starts the daily horizon on the date of the SoC estimate. A saved
        // recommendation can outlive that day, but its starting battery is no longer current.
        let todayKey = key.format(today)
        guard !plan.dailyTotals.contains(where: { $0.date < todayKey }) else { return nil }
        guard let end = calendar.date(byAdding: .day, value: 7, to: today) else { return nil }
        guard let sessions = Self.windows(plan: plan, now: now, end: end) else { return nil }
        let scale = 100 * efficiency / plan.capacityKwh
        // Ongoing driving can be in the total without a public date. Reserve it once, allowing for
        // the planner rounding each daily total and the horizon total to tenths.
        let remainder = plan.total10DayWallKwh - plan.dailyTotals.reduce(0) { $0 + $1.totalWallKwh }
        var driving = remainder > Double(plan.dailyTotals.count + 1) * 0.05 ? remainder : 0
        var result: [Day] = []
        let reservesRemainder = driving > 0
        var drivingTerms = reservesRemainder ? plan.dailyTotals.count + 1 : 0
        let initial = plan.estimatedSoc.socPct
        for offset in 0 ..< 7 {
            guard let date = calendar.date(byAdding: .day, value: offset, to: today),
                  let tomorrow = calendar.date(byAdding: .day, value: offset + 1, to: today) else { return nil }
            let dayKey = key.format(date)
            if let demand = plan.dailyTotals.first(where: { $0.date == dayKey }) {
                driving += demand.totalWallKwh
                drivingTerms += reservesRemainder ? -1 : 1
            }
            let added = sessions.reduce(0.0) { total, window in
                let elapsed = tomorrow.timeIntervalSince(window.interval.start)
                return total + window.wallKwh * min(1, max(0, elapsed / window.interval.duration))
            }
            let baseline = initial - driving * scale
            // Allow 0.05 kWh per rounded term. With a reserved remainder, elapsed
            // daily terms cancel out of the difference between horizon and daily sums.
            let chargedTerms = sessions.count { $0.interval.start < tomorrow }
            let margin = Double(drivingTerms) * 0.05 * scale + 1e-8
            result.append(Day(date: date, planned: min(100, max(0, baseline + added * scale)),
                              withoutCharging: max(0, baseline),
                              charging: sessions.contains { $0.interval.start < tomorrow && $0.interval.end > date },
                              plannedMargin: margin + Double(chargedTerms) * 0.05 * scale, drivingMargin: margin))
        }
        current = initial
        floor = plan.comfortFloorPct
        days = result
        windows = sessions
        needsChargingStop = plan.needsChargingStop == true || plan.status == "exceeds_capacity"
        timeZone = zone
    }

    private static func windows(plan: EvVehicleChargePlan, now: Date, end: Date) -> [Window]? {
        var sessions: [Window] = []
        for session in plan.sessions {
            guard let start = EvChargeNotificationPlanner.parseISO(session.startAt),
                  let finish = EvChargeNotificationPlanner.parseISO(session.endAt),
                  finish > start, finish > now, session.wallKwh >= 0 else { return nil }
            if start < end {
                sessions.append(Window(interval: DateInterval(start: start, end: finish),
                                       target: session.toSocPct, wallKwh: session.wallKwh))
            }
        }
        return sessions
    }
}
