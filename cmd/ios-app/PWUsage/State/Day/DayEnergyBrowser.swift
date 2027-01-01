import Foundation
import Observation
import PWUsageCore

/// The view owns animation and chart bindings. This model owns the clock and
/// the sequence of reads for the selected day. SwiftUI cancels the task on navigation.
@MainActor
@Observable
final class DayEnergyBrowser {
    private(set) var selection: Date?
    private(set) var history = DayHistory()
    private var now: Date

    init(date: Date?, now: Date, timeZone: TimeZone) {
        self.now = now
        select(date, now: now, timeZone: timeZone)
    }

    func request(scope: DayHistoryRequest.Scope) -> DayHistoryRequest {
        DayHistoryRequest(scope: scope, selection: selection, now: now)
    }

    func select(_ day: Date?, now: Date, timeZone: TimeZone) {
        self.now = now
        selection = day.flatMap { DayEnergyNavigation.clamped($0, now: now, timeZone: timeZone) }
    }

    func tick(now: Date, timeZone: TimeZone) {
        self.now = now
        selection = DayEnergyNavigation.resolved(selection, now: now, timeZone: timeZone)
    }

    func load(
        _ request: DayHistoryRequest,
        current: () -> Bool,
        fetch: (Date) async -> EnergyFlowDay?
    ) async {
        guard !Task.isCancelled, current() else { return }
        let load = history.begin(request)
        defer { history.finish(load) }
        for date in load.dates {
            guard !Task.isCancelled, current(), history.isCurrent(load) else { return }
            let day = await fetch(date)
            guard !Task.isCancelled, current() else { return }
            history.receive(day, for: date, load: load)
        }
    }
}
