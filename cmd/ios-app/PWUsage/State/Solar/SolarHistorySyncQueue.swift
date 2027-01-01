import Foundation
import PWUsageCore

/// A downloaded year file may commit only to the exact home and lifetime that requested it.
struct SolarHistorySyncToken: Sendable, Equatable {
    let scope: SolarForecastSiteScope
    let lifetime: UUID
}

/// Owned by SolarHistoryStore. All changes, including handing off to a waiter, happen on its actor.
struct SolarHistorySyncQueue {
    private struct Waiter {
        let id: UUID
        let continuation: CheckedContinuation<Void, any Error>
    }

    private struct Home {
        let lifetime = UUID()
        var owner: UUID?
        var waiters: [Waiter] = []
        var lateDays: [SiteDayRecord] = []
    }

    private var homes: [SolarForecastSiteScope: Home] = [:]

    mutating func token(for scope: SolarForecastSiteScope) -> SolarHistorySyncToken {
        if homes[scope] == nil { homes[scope] = Home() }
        return SolarHistorySyncToken(scope: scope, lifetime: homes[scope, default: Home()].lifetime)
    }

    func validate(_ token: SolarHistorySyncToken, for scope: SolarForecastSiteScope) throws {
        guard token.scope == scope, homes[scope]?.lifetime == token.lifetime else { throw CancellationError() }
    }

    func waiting(for scope: SolarForecastSiteScope) -> Int {
        homes[scope]?.waiters.count ?? 0
    }

    mutating func enqueue(
        scope: SolarForecastSiteScope, id: UUID, continuation: CheckedContinuation<Void, any Error>
    ) {
        if Task.isCancelled {
            continuation.resume(throwing: CancellationError())
        } else if homes[scope]?.owner == nil {
            homes[scope, default: Home()].owner = id
            continuation.resume()
        } else {
            homes[scope]?.waiters.append(Waiter(id: id, continuation: continuation))
        }
    }

    mutating func cancel(scope: SolarForecastSiteScope, id: UUID) {
        guard let index = homes[scope]?.waiters.firstIndex(where: { $0.id == id }) else { return }
        let waiter = homes[scope]?.waiters.remove(at: index)
        waiter?.continuation.resume(throwing: CancellationError())
    }

    /// Reserve the next turn before resuming it. A new arrival cannot jump the queue.
    mutating func release(scope: SolarForecastSiteScope, id: UUID) {
        guard homes[scope]?.owner == id else { return }
        homes[scope]?.lateDays.removeAll()
        if homes[scope]?.waiters.isEmpty == false, let next = homes[scope]?.waiters.removeFirst() {
            homes[scope]?.owner = next.id
            next.continuation.resume()
        } else {
            homes[scope]?.owner = nil
        }
    }

    mutating func invalidate(_ scope: SolarForecastSiteScope) {
        guard let home = homes.removeValue(forKey: scope) else { return }
        for waiter in home.waiters { waiter.continuation.resume(throwing: CancellationError()) }
    }

    mutating func invalidateAll() {
        for scope in Array(homes.keys) { invalidate(scope) }
    }

    mutating func record(_ days: [SiteDayRecord], for scope: SolarForecastSiteScope) {
        guard homes[scope]?.owner != nil else { return }
        homes[scope]?.lateDays.append(contentsOf: days)
    }

    mutating func drain(_ scope: SolarForecastSiteScope) -> [SiteDayRecord] {
        let days = homes[scope]?.lateDays ?? []
        homes[scope]?.lateDays = []
        return days
    }
}
