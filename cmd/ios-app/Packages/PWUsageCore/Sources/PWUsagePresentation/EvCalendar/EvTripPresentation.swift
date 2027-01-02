import Foundation
import PWUsageCore

struct EvTripGroup: Identifiable {
    let trips: [EvTripForecast]
    var id: String { trips.first?.stableKey ?? "" }

    var totalsLabel: String {
        let miles = trips.compactMap(\.distanceMiles).reduce(0, +)
        let kwh = trips.compactMap(\.estimatedWallKwh).reduce(0, +)
        var parts: [String] = []
        if miles > 0 { parts.append("\(miles.formatted(.number.precision(.fractionLength(0 ... 1)))) mi") }
        if kwh > 0 { parts.append("\(kwh.formatted(.number.precision(.fractionLength(0 ... 1)))) kWh") }
        return parts.joined(separator: " · ")
    }

    static func group(_ trips: [EvTripForecast]) -> [EvTripGroup] {
        var groups: [[EvTripForecast]] = []
        for trip in trips {
            if !trip.excluded,
               trip.chainedFromPrevious,
               let lastGroup = groups.last,
               let previous = lastGroup.last,
               !previous.excluded,
               previous.date == trip.date,
               previous.vehicleJobId == trip.vehicleJobId {
                groups[groups.count - 1].append(trip)
            } else {
                groups.append([trip])
            }
        }
        return groups.map(EvTripGroup.init)
    }
}

extension EvTripForecast {
    /// The line under a trip's title: its start, then why it isn't in the plan, or how far and how much.
    func detail(timeZoneID: String, locale: Locale = .current) -> String {
        var parts: [String] = []
        if let start = EvCalendarDateFormatting.parseISO(startAt) {
            var style = Date.FormatStyle(date: .omitted, time: .shortened, locale: locale)
            style.timeZone = TimeZone(identifier: timeZoneID) ?? .gmt
            parts.append(style.format(start))
        }
        if excluded {
            parts.append("Excluded")
        } else if let skipReason {
            parts.append(Self.reasonLabel(skipReason))
        } else {
            let number = FloatingPointFormatStyle<Double>.number.precision(.fractionLength(0 ... 1)).locale(locale)
            if let distanceMiles { parts.append("\(distanceMiles.formatted(number)) mi") }
            if let estimatedWallKwh { parts.append("\(estimatedWallKwh.formatted(number)) kWh") }
        }
        return parts.joined(separator: " · ")
    }

    static func reasonLabel(_ reason: String) -> String {
        switch reason {
        case "ignored_location": "Ignored place"
        case "exceeds_max_miles", "over_driving_limit": "Over round-trip cap"
        case "location_not_found": "Location not found"
        case "untagged": "Tag required"
        case "geocode_failed": "Location not matched"
        case "route_failed": "Route unavailable"
        default: reason
        }
    }

    func with(
        chainedFromPrevious: Bool? = nil,
        excluded: Bool? = nil,
        skipReason: String? = nil
    ) -> EvTripForecast {
        EvTripForecast(
            id: id,
            subscriptionId: subscriptionId,
            vehicleJobId: vehicleJobId,
            eventUidHash: eventUidHash,
            date: date,
            startAt: startAt,
            endAt: endAt,
            displayTitle: displayTitle,
            distanceMiles: distanceMiles,
            estimatedWallKwh: estimatedWallKwh,
            chainedFromPrevious: chainedFromPrevious ?? self.chainedFromPrevious,
            excluded: excluded ?? self.excluded,
            skipReason: skipReason ?? self.skipReason
        )
    }
}
