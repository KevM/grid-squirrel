import Foundation

struct SolarHistoryStoredDay: Codable, Equatable {
    let dayStart: Date
    var slots: [Float?]
    var load: [Float?]?
    var grid: [Float?]?
    var battery: [Float?]?
    var soc: [Float?]?

    init(
        dayStart: Date,
        slots: [Float?],
        load: [Float?]? = nil,
        grid: [Float?]? = nil,
        battery: [Float?]? = nil,
        soc: [Float?]? = nil
    ) {
        self.dayStart = dayStart
        self.slots = slots
        self.load = load
        self.grid = grid
        self.battery = battery
        self.soc = soc
    }
}

/// The site's sync state in `<hash>.json`. Days live in one file per year (`SolarHistoryYearFile`); a
/// store written before that still carries them here, is read as is, and moves on its next save.
struct SolarHistoryPersisted: Codable {
    var timeZone: String?
    var syncedThrough: Date?
    var syncedAt: Date?
    var isEnabled: Bool?
    /// The cycle start of the last complete full flow read, and the watermark flow reads resume from.
    var flowsSyncedFrom: String?
    var flowsSyncedThrough: Date?
    var days: [SolarHistoryStoredDay] = []
    /// Years whose file must be rewritten at the next save. Never encoded.
    var dirtyYears: Set<Int> = []

    private enum CodingKeys: String, CodingKey {
        case timeZone, syncedThrough, syncedAt, isEnabled, flowsSyncedFrom, flowsSyncedThrough, days
    }

    init() {}

    init(from decoder: any Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        timeZone = try values.decodeIfPresent(String.self, forKey: .timeZone)
        syncedThrough = try values.decodeIfPresent(Date.self, forKey: .syncedThrough)
        syncedAt = try values.decodeIfPresent(Date.self, forKey: .syncedAt)
        isEnabled = try values.decodeIfPresent(Bool.self, forKey: .isEnabled)
        flowsSyncedFrom = try values.decodeIfPresent(String.self, forKey: .flowsSyncedFrom)
        flowsSyncedThrough = try values.decodeIfPresent(Date.self, forKey: .flowsSyncedThrough)
        days = try values.decodeIfPresent([SolarHistoryStoredDay].self, forKey: .days) ?? []
    }

    /// Days are not written here: they go to the year files.
    func encode(to encoder: any Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encodeIfPresent(timeZone, forKey: .timeZone)
        try values.encodeIfPresent(syncedThrough, forKey: .syncedThrough)
        try values.encodeIfPresent(syncedAt, forKey: .syncedAt)
        try values.encodeIfPresent(isEnabled, forKey: .isEnabled)
        try values.encodeIfPresent(flowsSyncedFrom, forKey: .flowsSyncedFrom)
        try values.encodeIfPresent(flowsSyncedThrough, forKey: .flowsSyncedThrough)
    }
}

/// One calendar year of days, with slots as little-endian Float32 (NaN for no reading): a ten-year
/// store is a few megabytes, and saving a day rewrites only its year.
struct SolarHistoryYearFile: Codable {
    var year: Int
    var dayStarts: [Date]
    var counts: [Int]
    var slots: Data
    var flowMask: [UInt8]?
    var load: Data?
    var grid: Data?
    var battery: Data?
    var soc: Data?

    init(year: Int, days: [SolarHistoryStoredDay]) {
        self.year = year
        dayStarts = days.map(\.dayStart)
        counts = days.map(\.slots.count)
        slots = Self.encodeSeries(days.map(\.slots), capacity: counts.reduce(0, +))
        var mask = Array(repeating: UInt8(0), count: days.count)
        let loadData = Self.encodeOptionalSeries(days, bit: 1, mask: &mask, series: \.load)
        let gridData = Self.encodeOptionalSeries(days, bit: 2, mask: &mask, series: \.grid)
        let batteryData = Self.encodeOptionalSeries(days, bit: 4, mask: &mask, series: \.battery)
        let socData = Self.encodeOptionalSeries(days, bit: 8, mask: &mask, series: \.soc)
        if mask.contains(where: { $0 != 0 }) {
            flowMask = mask
            load = loadData
            grid = gridData
            battery = batteryData
            soc = socData
        }
    }

    /// Validate counts against the actual bytes before they drive array allocation or offsets.
    /// A malformed year must not become a plausible partial history on the next save.
    func decodedDays() throws -> [SolarHistoryStoredDay] {
        guard dayStarts.count == counts.count, flowMask == nil || flowMask?.count == counts.count else {
            throw CocoaError(.fileReadCorruptFile)
        }
        try validateSeries(slots, bit: nil)
        try validateSeries(load, bit: 1)
        try validateSeries(grid, bit: 2)
        try validateSeries(battery, bit: 4)
        try validateSeries(soc, bit: 8)
        var solarOffset = 0
        var loadCursor = SeriesCursor(data: load, mask: flowMask, bit: 1)
        var gridCursor = SeriesCursor(data: grid, mask: flowMask, bit: 2)
        var batteryCursor = SeriesCursor(data: battery, mask: flowMask, bit: 4)
        var socCursor = SeriesCursor(data: soc, mask: flowMask, bit: 8)
        return zip(dayStarts, counts).enumerated().map { index, pair in
            let (dayStart, count) = pair
            let solar = Self.decodeSlots(from: slots, offset: &solarOffset, count: count)
            return SolarHistoryStoredDay(
                dayStart: dayStart,
                slots: solar,
                load: loadCursor.next(at: index, count: count),
                grid: gridCursor.next(at: index, count: count),
                battery: batteryCursor.next(at: index, count: count),
                soc: socCursor.next(at: index, count: count)
            )
        }
    }

    private func validateSeries(_ data: Data?, bit: UInt8?) throws {
        let width = MemoryLayout<UInt32>.size
        var remaining = data?.count ?? 0
        for (index, count) in counts.enumerated() {
            if let bit, (flowMask?[index] ?? 0) & bit == 0 { continue }
            guard count >= 0, count <= remaining / width else { throw CocoaError(.fileReadCorruptFile) }
            remaining -= count * width
        }
        guard remaining == 0 else { throw CocoaError(.fileReadCorruptFile) }
    }

    private struct SeriesCursor {
        let data: Data?
        let mask: [UInt8]?
        let bit: UInt8
        var offset = 0

        mutating func next(at index: Int, count: Int) -> [Float?]? {
            guard let data, let mask, index < mask.count, (mask[index] & bit) != 0 else { return nil }
            return SolarHistoryYearFile.decodeSlots(from: data, offset: &offset, count: count)
        }
    }

    private static func encodeOptionalSeries(
        _ days: [SolarHistoryStoredDay],
        bit: UInt8,
        mask: inout [UInt8],
        series: KeyPath<SolarHistoryStoredDay, [Float?]?>
    ) -> Data? {
        var present: [[Float?]] = []
        var total = 0
        for (index, day) in days.enumerated() {
            guard let values = day[keyPath: series] else { continue }
            mask[index] |= bit
            present.append(values)
            total += values.count
        }
        return present.isEmpty ? nil : encodeSeries(present, capacity: total)
    }

    private static func encodeSeries(_ seriesList: [[Float?]], capacity: Int) -> Data {
        var data = Data(capacity: capacity * MemoryLayout<UInt32>.size)
        for series in seriesList {
            for slot in series {
                var bits = (slot ?? .nan).bitPattern.littleEndian
                withUnsafeBytes(of: &bits) { data.append(contentsOf: $0) }
            }
        }
        return data
    }

    private static func decodeSlots(from data: Data, offset: inout Int, count: Int) -> [Float?] {
        let values = (0 ..< count).map { index -> Float? in
            let position = (offset + index) * MemoryLayout<UInt32>.size
            guard position + MemoryLayout<UInt32>.size <= data.count else { return nil }
            let bits = data.withUnsafeBytes { $0.loadUnaligned(fromByteOffset: position, as: UInt32.self) }
            let value = Float(bitPattern: UInt32(littleEndian: bits))
            return value.isNaN ? nil : value
        }
        offset += count
        return values
    }
}
