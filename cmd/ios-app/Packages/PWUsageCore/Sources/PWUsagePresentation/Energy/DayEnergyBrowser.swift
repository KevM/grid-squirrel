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
    enum Direction { case earlier, later, none }
    private(set) var direction = Direction.none
    private(set) var swipeOffset = 0.0
    var selectedTime: Date?
    var visibleRange: ClosedRange<Date>?

    func resetInspection() {
        selectedTime = nil
        visibleRange = nil
    }

    func drag(_ translation: Double, now: Date, timeZone: TimeZone) {
        let allowed = DayEnergyNavigation.canStepForward(from: selection, now: now, timeZone: timeZone)
        swipeOffset = DayEnergyScreen.swipeOffset(translation, canStepForward: allowed)
    }

    func destination(by delta: Int, now: Date, timeZone: TimeZone) -> Direction {
        if delta < 0 { return .earlier }
        if delta > 0, DayEnergyNavigation.canStepForward(from: selection, now: now, timeZone: timeZone) {
            return .later
        }
        return .none
    }

    func finishSwipe(_ move: Direction, now: Date, timeZone: TimeZone) {
        swipeOffset = 0
        guard move != .none else { return }
        let date = DayEnergyNavigation.stepped(selection, by: move == .earlier ? -1 : 1,
                                               now: now, timeZone: timeZone)
        select(date, now: now, timeZone: timeZone)
        direction = move
    }

    func followClock(now: () -> Date, timeZone: () -> TimeZone,
                     wait: () async throws -> Void = { try await Task.sleep(for: .seconds(60)) }) async {
        while !Task.isCancelled {
            do { try await wait() } catch { return }
            guard !Task.isCancelled else { return }
            tick(now: now(), timeZone: timeZone())
        }
    }

    init(date: Date?, now: Date, timeZone: TimeZone) {
        self.now = now
        select(date, now: now, timeZone: timeZone)
    }

    func request(scope: DayHistoryRequest.Scope) -> DayHistoryRequest {
        DayHistoryRequest(scope: scope, selection: selection, now: now)
    }

    func select(_ day: Date?, now: Date, timeZone: TimeZone) {
        self.now = now
        resetInspection()
        direction = .none
        swipeOffset = 0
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
