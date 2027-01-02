import Foundation
import PWUsageCore

extension EvPlannedChargeSession {
    func isDaylight(in zone: TimeZone) -> Bool {
        guard let start = EvTimeline.instant(startAt) else { return false }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        return (8 ..< 18).contains(calendar.component(.hour, from: start))
    }

    var energySource: String? {
        guard usesExportCushion else { return nil }
        guard gridKwh > 0 else { return "Uses your export cushion" }
        let grid = gridKwh.formatted(.number.precision(.fractionLength(0 ... 1)))
        let cushion = exportCushionKwh.formatted(.number.precision(.fractionLength(0 ... 1)))
        return "\(grid) kWh grid · \(cushion) kWh export cushion"
    }

    func interval(zone: TimeZone) -> String {
        guard let start = EvTimeline.instant(startAt), let end = EvTimeline.instant(endAt) else { return periodName }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let style = Date.FormatStyle(date: .omitted, time: .shortened, timeZone: zone)
        let finish = calendar.isDate(start, inSameDayAs: end) ? style : style.weekday(.abbreviated)
        return "\(start.formatted(style)) – \(end.formatted(finish))"
    }
}

extension EvTimeline.Point {
    /// An immediate charge begins at the whole second of issue and can move until it ends.
    func canAdjust(issuedAt: String, now: Date) -> Bool {
        guard let start = EvTimeline.instant(startAt), let issued = EvTimeline.instant(issuedAt),
              let end = endAt.flatMap(EvTimeline.instant), end > now else { return false }
        return start > now || start.timeIntervalSince1970 == floor(issued.timeIntervalSince1970)
    }
}
