#if canImport(FoundationEssentials)
    import FoundationEssentials
#else
    import Foundation
#endif

extension EvTimeline {
    /// Sample data only. Anonymous driving carries no appointment identity or location.
    public static func demo(plan: EvVehicleChargePlan, trips: [EvTripForecast], efficiency: Double,
                            zone: TimeZone, now: Date, sharedDrive: (at: Date, wallKwh: Double)? = nil,
                            skippingFirst: Bool = false) -> Self {
        let active = trips.filter {
            $0.vehicleJobId == plan.vehicleJobId && !$0.excluded && $0.skipReason == nil
                && (instant($0.endAt) ?? .distantPast) > now
        }
        var changes = active.enumerated().map { index, trip in
            let chained = index + 1 < active.count && active[index + 1].chainedFromPrevious
            return Change(trip: trip.id, start: trip.startAt, end: trip.endAt,
                          delta: -(trip.estimatedWallKwh ?? 0) * efficiency * 100 / plan.capacityKwh,
                          endpoint: chained ? .stop : .home)
        }
        if let sharedDrive {
            let time = sharedDrive.at.ISO8601Format()
            changes.append(Change(trip: nil, start: time, end: time,
                                  delta: -sharedDrive.wallKwh * efficiency * 100 / plan.capacityKwh,
                                  endpoint: .unknown))
        }
        let sessions = plan.sessions.enumerated().dropFirst(skippingFirst ? 1 : 0).map {
            Session(key: "charge-\($0.offset)", charge: $0.element)
        }
        for session in sessions {
            let charge = session.charge
            changes.append(Change(trip: nil, start: charge.startAt, end: charge.endAt,
                                  delta: charge.toSocPct - charge.fromSocPct, endpoint: .home, session: session.key))
        }
        changes.sort { $0.start < $1.start }
        let initial = plan.estimatedSoc.socPct
        var level: Double? = initial
        let points = changes.map { $0.apply(to: &level) }
        let dates = demoDays(changes: changes, initial: initial, zone: zone, now: now)
        let shortfall = points.first { ($0.afterPct ?? -1) < plan.comfortFloorPct }
        let needsStop = plan.needsChargingStop == true || plan.status == "exceeds_capacity"
        return Self(version: .first, vehicleJobId: plan.vehicleJobId, timeZone: zone.identifier,
                    currencyCode: "USD", revision: "demo-" + now.ISO8601Format(),
                    previewToken: nil, asOf: now.ISO8601Format(),
                    validUntil: now.addingTimeInterval(300).ISO8601Format(), coverageEnd: dates.last?.date ?? "",
                    status: plan.status, needsChargingStop: needsStop, anchorAt: nil,
                    currentPct: initial, floorPct: plan.comfortFloorPct,
                    points: points, days: dates, sessions: sessions,
                    firstShortfallAt: shortfall?.startAt, reasonTripId: nil)
    }

    private struct Change {
        let trip: Int?
        let start: String
        let end: String
        let delta: Double
        let endpoint: Endpoint
        var session: String?

        func apply(to level: inout Double?) -> Point {
            let before = level
            level = level.flatMap { $0 + delta < 0 ? nil : min(100, $0 + delta) }
            let kind: Kind = session != nil ? .charge : trip == nil ? .other : .trip
            let key = session ?? trip.map { "trip-\($0)" } ?? "other-0"
            return Point(key: key, kind: kind,
                         tripId: trip, sessionKey: session, startAt: start, endAt: end,
                         beforePct: before, afterPct: level, endpoint: endpoint,
                         quality: level == nil ? .unknown : kind == .other ? .partial : .estimated)
        }
    }

    private static func demoDays(changes: [Change], initial: Double, zone: TimeZone, now: Date) -> [Day] {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let format = Date.ISO8601FormatStyle(timeZone: zone).year().month().day()
        return localDays(from: now, zone: zone).compactMap { date in
            guard let midnight = calendar.date(byAdding: .day, value: 1, to: date) else { return nil }
            var level: Double? = initial
            for change in changes {
                guard let start = instant(change.start), let end = instant(change.end) else { continue }
                if end <= midnight {
                    _ = change.apply(to: &level)
                } else if change.trip == nil, start < midnight {
                    let fraction = midnight.timeIntervalSince(start) / end.timeIntervalSince(start)
                    level = level.map { $0 + change.delta * fraction }
                }
            }
            return Day(date: date.formatted(format), endPct: level)
        }
    }
}
