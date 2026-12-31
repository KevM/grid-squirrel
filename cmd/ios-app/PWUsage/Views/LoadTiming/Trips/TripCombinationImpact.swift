import Foundation
import PWUsageCore

/// Compare the same stops across validated forecasts. A charge between now and the
/// outing changes its starting level, so ending levels alone can't measure savings.
struct TripCombinationImpact {
    let saved: Int
    let detail: String?

    @MainActor
    init?(key: String, before: EvTimelineModel.Ready, after: EvTimelineModel.Ready) {
        let old = before.wire
        let new = after.wire
        guard old.vehicleJobId == new.vehicleJobId,
              old.timeZone == new.timeZone, before.request.plan.capacityKwh == after.request.plan.capacityKwh,
              let trip = after.joined.first(where: { $0.stableKey == key }), trip.chainedFromPrevious,
              before.joined.first(where: { $0.stableKey == key })?.chainedFromPrevious == false else { return nil }
        let chain = TimelineTripChain(trip: trip, ordered: after.joined)
        guard chain.index > 0 else { return nil }
        let keys = Set(chain.trips.map(\.stableKey))
        let previous = before.joined.filter { keys.contains($0.stableKey) }
        guard previous.map(\.stableKey) == chain.trips.map(\.stableKey),
              zip(previous, chain.trips).allSatisfy({ earlier, later in
                  earlier.startAt == later.startAt && earlier.endAt == later.endAt &&
                      !earlier.excluded && earlier.skipReason == nil &&
                      (later.stableKey == key || earlier.chainedFromPrevious == later.chainedFromPrevious)
              }),
              let separate = Self.usage(previous, in: old), let combined = Self.usage(chain.trips, in: new)
        else { return nil }
        saved = Int((separate - combined).rounded())
        guard saved > 0 else { return nil }
        let unchanged = Self.sameOtherDriving(before.joined, after.joined, excluding: keys)
        detail = unchanged ? Self.removedCharge(old, new, before: chain.trips[0].startAt) : nil
    }

    // A calendar refresh can assign new database IDs to every stop, even when the drives are unchanged.
    private static func sameOtherDriving(_ before: [EvTripForecast], _ after: [EvTripForecast],
                                         excluding keys: Set<String>) -> Bool {
        func other(_ trip: EvTripForecast) -> Bool {
            !trip.excluded && trip.skipReason == nil && !keys.contains(trip.stableKey)
        }
        let old = before.filter(other)
        let new = after.filter(other)
        return old.count == new.count && zip(old, new).allSatisfy { prior, later in
            prior.stableKey == later.stableKey && prior.startAt == later.startAt && prior.endAt == later.endAt &&
                prior.chainedFromPrevious == later.chainedFromPrevious &&
                prior.estimatedWallKwh == later.estimatedWallKwh
        }
    }

    private static func usage(_ trips: [EvTripForecast], in wire: EvTimeline) -> Double? {
        var total = 0.0
        for trip in trips {
            guard let point = wire.points.first(where: { $0.kind == .trip && $0.tripId == trip.id }),
                  point.quality == .estimated, let start = point.beforePct, let end = point.afterPct,
                  start >= end else { return nil }
            total += start - end
        }
        return total
    }

    private static func removedCharge(_ old: EvTimeline, _ new: EvTimeline, before event: String) -> String? {
        guard !new.needsChargingStop, new.firstShortfallAt == nil, old.floorPct == new.floorPct,
              abs(old.currentPct - new.currentPct) < 0.01,
              let zone = TimeZone(identifier: old.timeZone), let start = EvTimeline.instant(event),
              let now = EvTimeline.instant(new.asOf), let first = old.sessions.first,
              let charge = EvTimeline.instant(first.charge.startAt), now < charge, charge < start else { return nil }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        for session in new.sessions {
            guard let date = EvTimeline.instant(session.charge.startAt), date > start,
                  !calendar.isDate(date, inSameDayAs: charge) else { return nil }
        }
        let weekday = charge.formatted(Date.FormatStyle(timeZone: zone).weekday(.wide))
        return "\(weekday)’s charge is no longer needed."
    }
}
