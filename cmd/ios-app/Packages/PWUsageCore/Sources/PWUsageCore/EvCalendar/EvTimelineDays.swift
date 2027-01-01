#if canImport(FoundationEssentials)
    import FoundationEssentials
#else
    import Foundation
#endif

extension EvTimeline {
    public struct OutlookDay: Identifiable, Sendable {
        public let id: String
        public let date: Date
        public let events: [Point]
        public let low: Double?
        public let end: Double?
        public let needsStop: Bool
    }

    /// Calendar sync replaces database rows before the new battery projection arrives.
    /// Keep the forecast values and event identity, but direct actions to the current trip.
    /// These display points never replace the original points used for plan validation.
    public static func displayDays(_ days: [OutlookDay], joined: [EvTripForecast],
                                   current: [EvTripForecast]) -> [OutlookDay] {
        func eventKey(_ trip: EvTripForecast) -> String {
            "event-\(trip.subscriptionId):\(trip.stableKey)"
        }
        var originals: [Int: String] = [:]
        var active: [String: Int] = [:]
        for trip in joined { originals[trip.id] = eventKey(trip) }
        for trip in current where !trip.excluded && trip.skipReason == nil {
            active[eventKey(trip)] = trip.id
        }
        return days.map { day in
            let events = day.events.compactMap { point -> Point? in
                guard let id = point.tripId else { return point }
                guard let key = originals[id], let currentID = active[key] else { return nil }
                return Point(key: key, kind: point.kind, tripId: currentID,
                             sessionKey: point.sessionKey, startAt: point.startAt, endAt: point.endAt,
                             beforePct: point.beforePct, afterPct: point.afterPct,
                             endpoint: point.endpoint, quality: point.quality,
                             temperatureAdjusted: point.temperatureAdjusted)
            }
            return OutlookDay(id: day.id, date: day.date, events: events, low: day.low,
                              end: day.end, needsStop: day.needsStop)
        }
    }

    public static func instant(_ value: String) -> Date? {
        EvChargeNotificationPlanner.parseISO(value)
    }

    static func localDays(from date: Date, zone: TimeZone) -> [Date] {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        return (0 ..< 3).compactMap { calendar.date(byAdding: .day, value: $0, to: calendar.startOfDay(for: date)) }
    }

    public var outlook: [OutlookDay]? {
        guard let zone = TimeZone(identifier: timeZone), let now = Self.instant(asOf),
              Set(points.map(\.key)).count == points.count,
              Set(sessions.map(\.key)).count == sessions.count,
              points.compactMap(\.sessionKey) == sessions.map(\.key),
              points.allSatisfy(valid) else { return nil }
        let format = Date.ISO8601FormatStyle(timeZone: zone).year().month().day()
        let events = points.compactMap { point -> (Date, Point)? in
            guard let date = Self.instant(point.startAt) else { return nil }
            return (max(now, date), point)
        }.sorted { $0.0 < $1.0 }
        let grouped = Dictionary(grouping: events) { $0.0.formatted(format) }
        var previous: Double? = currentPct
        let warning = firstShortfallAt.flatMap(Self.instant)?.formatted(format)
        return Self.localDays(from: now, zone: zone).map { date in
            let key = date.formatted(format)
            let rows = grouped[key]?.map(\.1) ?? []
            let end = days.first { $0.date == key }?.endPct
            let low = ([previous, end] + rows.flatMap { [$0.beforePct, $0.afterPct] }).compactMap(\.self).min()
            previous = end
            return OutlookDay(id: key, date: date, events: rows, low: low, end: end,
                              needsStop: needsChargingStop && warning == key)
        }
    }

    private func valid(_ point: Point) -> Bool {
        guard let start = Self.instant(point.startAt),
              [point.beforePct, point.afterPct].compactMap(\.self).allSatisfy({ (0 ... 100).contains($0) }),
              (point.kind == .trip) == (point.tripId != nil),
              (point.kind == .charge) == (point.sessionKey != nil) else { return false }
        if let end = point.endAt, (Self.instant(end) ?? .distantPast) < start { return false }
        guard let key = point.sessionKey else { return true }
        guard let charge = sessions.first(where: { $0.key == key })?.charge else { return false }
        return charge.startAt == point.startAt && charge.endAt == point.endAt
    }

    public func matches(_ plan: EvVehicleChargePlan, trips: [EvTripForecast], forecastAt: String? = nil) -> Bool {
        let projected = sessions.map(\.charge)
        let planned = plan.sessions
        guard vehicleJobId == plan.vehicleJobId, abs(currentPct - plan.estimatedSoc.socPct) < 0.01,
              floorPct == plan.comfortFloorPct,
              anchorAt == nil || anchorAt == plan.estimatedSoc.recordedAt,
              status == plan.status || (plan.status == "exceeds_capacity" && needsChargingStop),
              projected.count == planned.count else { return false }
        if projected != planned {
            guard let forecastAt, let first = projected.first, let original = planned.first,
                  projected.dropFirst() == planned.dropFirst(),
                  first.matchesImmediate(original, forecastAt: forecastAt, asOf: asOf) else { return false }
        }
        let visible = trips.filter { $0.vehicleJobId == vehicleJobId && !$0.excluded && $0.skipReason == nil }
        let ids = points.compactMap(\.tripId)
        guard Set(ids).count == ids.count, let now = Self.instant(asOf),
              visible.allSatisfy({ trip in
                  trip.date > coverageEnd || (Self.instant(trip.endAt) ?? .distantPast) <= now
                      || (trip.distanceMiles == nil && trip.estimatedWallKwh == nil) || ids.contains(trip.id)
              }) else { return false }
        return points.allSatisfy { point in
            guard let id = point.tripId else { return true }
            guard let trip = visible.first(where: { $0.id == id }),
                  let start = Self.instant(trip.startAt), let end = Self.instant(trip.endAt),
                  let departure = Self.instant(point.startAt),
                  let arrival = point.endAt.flatMap(Self.instant) else { return false }
            return departure <= start && end <= arrival && departure <= arrival
        }
    }
}
