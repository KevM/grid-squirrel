import Foundation
import PWUsageCore

/// Owns the billing-cycle backfill. One run may finish after a site switch,
/// so only its own token may clear the current task.
@MainActor
final class SavingsFlowSync {
    struct Request {
        let scope: SolarForecastSiteScope
        let cycle: DateInterval
        let cycleStartDay: String
        let minimumThrough: Date
        let expectedThrough: Date?
        let now: Date

        init?(bill: MobileBillResponse, accountScopeID: String, now: Date) {
            let current = bill.currentBill
            guard current.cycleStart < current.cycleEnd,
                  let zone = TimeZone(identifier: bill.site.timezone) else { return nil }
            scope = SolarForecastSiteScope(accountScopeID: accountScopeID, siteID: bill.site.id)
            cycle = DateInterval(start: current.cycleStart, end: current.cycleEnd)
            cycleStartDay = SolarHistoryStore.dayString(current.cycleStart, timeZone: zone)
            var calendar = Calendar(identifier: .gregorian)
            calendar.timeZone = zone
            minimumThrough = calendar.startOfDay(for: now).addingTimeInterval(-300)
            expectedThrough = bill.sources.energyDataThrough
            self.now = now
        }

        func needsSync(in history: SolarHistoryStore) async -> Bool {
            guard (try? await history.hasSyncedFlows(
                      covering: cycleStartDay, through: minimumThrough, scope: scope
                  )) == true, let days = try? await history.flowDays(scope: scope, from: cycle.start, to: cycle.end),
                  !days.isEmpty else { return true }
            if (try? await history.oldestDayMissingFlows(scope: scope)) != nil { return true }
            guard let expectedThrough else { return false }
            guard let local = SavingsFlowSync.latestFlowReading(in: days, cycle: cycle) else { return true }
            return local < expectedThrough
        }
    }

    private(set) var task: Task<Void, Never>?
    private var token = UUID()

    deinit { task?.cancel() }

    func cancel() {
        token = UUID()
        task?.cancel()
        task = nil
    }

    func start(
        _ request: Request, history: SolarHistoryStore, api: any SiteDaysAPI,
        authorized: @escaping @MainActor () -> Bool, refresh: @escaping @MainActor () async -> Void
    ) async {
        // Check again after disk access because another caller may have started the backfill.
        let current = token
        guard task == nil, authorized(), !Task.isCancelled, await request.needsSync(in: history),
              current == token, task == nil, authorized(), !Task.isCancelled else { return }
        let run = UUID()
        token = run
        task = Task { [weak self] in
            defer { if self?.token == run { self?.task = nil } }
            guard authorized(), !Task.isCancelled else { return }
            _ = try? await history.syncFlows(
                scope: request.scope, api: api, cycleStartDay: request.cycleStartDay, now: request.now
            )
            guard authorized(), !Task.isCancelled else { return }
            await refresh()
        }
    }

    nonisolated static func latestFlowReading(in days: [EnergyFlowDay], cycle: DateInterval) -> Date? {
        var latest: Date?
        for day in days {
            for (index, reading) in day.gridWh.enumerated() where reading != nil {
                let instant = day.dayStart.addingTimeInterval(TimeInterval(index) * 300)
                guard instant >= cycle.start, instant < cycle.end else { continue }
                latest = max(latest ?? instant, instant)
            }
        }
        return latest
    }
}
