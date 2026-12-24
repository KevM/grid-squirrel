import Foundation

/// Revoke shared access before suspending. Failed removals must block the next account
/// even when the in-memory dashboard has already been emptied.
@MainActor
struct HomeCleanup {
    let clearWidgets: () -> Bool
    let endActivities: () async -> Void
    let clearNotifications: () async -> Void
    let clearHistory: () async throws -> Void

    func run() async throws {
        let removed = clearWidgets()
        await endActivities()
        await clearNotifications()
        try await clearHistory()
        if !removed { throw CocoaError(.fileWriteUnknown) }
    }
}
