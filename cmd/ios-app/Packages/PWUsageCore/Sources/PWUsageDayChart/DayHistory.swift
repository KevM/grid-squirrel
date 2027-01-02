import Foundation

/// A screen request changes at local midnight, even when the selected date stays fixed.
/// A new generation prevents sharing data across visits to the same site.
public struct DayHistoryRequest: Hashable, Sendable {
    public struct Scope: Hashable, Sendable {
        let siteID: String
        let generation: Int
        public let timeZone: TimeZone

        public init(siteID: String, generation: Int, timeZone: TimeZone) {
            self.siteID = siteID
            self.generation = generation
            self.timeZone = timeZone
        }
    }

    public let scope: Scope
    public let today: Date
    public let day: Date

    public init(scope: Scope, selection: Date?, now: Date) {
        self.scope = scope
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = scope.timeZone
        today = calendar.startOfDay(for: now)
        day = calendar.startOfDay(for: selection ?? now)
    }

    public var isToday: Bool { day == today }
    public var isFuture: Bool { day > today }

    /// Today can warm yesterday. Forecast days never touch historical storage.
    var historicalDays: [Date] {
        guard !isFuture else { return [] }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = scope.timeZone
        return [0, -1, 1].compactMap { offset in
            guard let date = calendar.date(byAdding: .day, value: offset, to: day), date < today else {
                return nil
            }
            return date
        }
    }
}

/// One screen's bounded history. The active date is fetched before either neighbor.
/// Only the most recent load may change the cache or finish its loading indicator.
public struct DayHistory: Sendable {
    public struct Load: Sendable {
        let revision: Int
        let request: DayHistoryRequest
        public let dates: [Date]
    }

    private var scope: DayHistoryRequest.Scope?
    private var revision = 0
    private var days: [Date: EnergyFlowDay] = [:]
    private var recency: [Date] = []
    private var loading: DayHistoryRequest?
    private let capacity: Int

    public init(capacity: Int = 15) {
        self.capacity = max(3, capacity)
    }

    public func readings(for request: DayHistoryRequest, live: EnergyFlowDay? = nil) -> EnergyFlowDay? {
        if request.isToday { return live?.dayStart == request.day ? live : nil }
        guard scope == request.scope, request.day < request.today else { return nil }
        return days[request.day]
    }

    public func isLoading(_ request: DayHistoryRequest) -> Bool {
        loading == request
    }

    public mutating func begin(_ request: DayHistoryRequest) -> Load {
        if scope != request.scope {
            scope = request.scope
            days.removeAll()
            recency.removeAll()
        }
        revision += 1
        let dates = request.historicalDays
        for date in dates where days[date] != nil { touch(date) }
        let missing = dates.filter { days[$0] == nil }
        loading = missing.contains(request.day) ? request : nil
        return Load(revision: revision, request: request, dates: missing)
    }

    public func isCurrent(_ load: Load) -> Bool {
        revision == load.revision
    }

    public mutating func receive(_ day: EnergyFlowDay?, for date: Date, load: Load) {
        guard isCurrent(load), load.dates.contains(date) else { return }
        if date == load.request.day { loading = nil }
        guard let day, day.dayStart == date else { return }
        days[date] = day
        touch(date)
        if recency.count > capacity { days.removeValue(forKey: recency.removeFirst()) }
    }

    public mutating func finish(_ load: Load) {
        guard isCurrent(load) else { return }
        loading = nil
        revision += 1
    }

    private mutating func touch(_ date: Date) {
        recency.removeAll { $0 == date }
        recency.append(date)
    }
}
