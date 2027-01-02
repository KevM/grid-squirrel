import Foundation
import PWUsageCore

extension SolarHistoryStore {
    func generationToken(scope: SolarForecastSiteScope) -> SolarHistorySyncToken {
        syncQueue.token(for: scope)
    }

    func waitingSyncCount(scope: SolarForecastSiteScope) -> Int {
        syncQueue.waiting(for: scope)
    }

    /// Cancellation while queued removes only this caller. If the previous owner has
    /// already granted the turn, release it before propagating cancellation.
    func acquireSync(scope: SolarForecastSiteScope, id: UUID) async throws -> SolarHistorySyncToken {
        try Task.checkCancellation()
        let token = generationToken(scope: scope)
        do {
            try await withTaskCancellationHandler {
                try await withCheckedThrowingContinuation { continuation in
                    syncQueue.enqueue(scope: scope, id: id, continuation: continuation)
                }
            } onCancel: {
                Task { await self.cancelWaitingSync(scope: scope, id: id) }
            }
            try validateSync(token, for: scope)
            return token
        } catch {
            syncQueue.release(scope: scope, id: id)
            throw error
        }
    }

    private func cancelWaitingSync(scope: SolarForecastSiteScope, id: UUID) {
        syncQueue.cancel(scope: scope, id: id)
    }

    func validateSync(_ token: SolarHistorySyncToken, for scope: SolarForecastSiteScope) throws {
        try Task.checkCancellation()
        try syncQueue.validate(token, for: scope)
    }

    /// A page may have been suspended while Today or a verified year file committed.
    func applyLateDays(scope: SolarForecastSiteScope, to state: inout SolarHistoryPersisted) {
        _ = store(days: syncQueue.drain(scope), in: &state, maximumFetchedAt: nil)
    }
}
