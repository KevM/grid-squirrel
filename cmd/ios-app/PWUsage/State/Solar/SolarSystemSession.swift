import Observation
import PWUsageCore

/// The panels and editor belong to one visit to a home. Returning to the same site
/// after an account or site switch starts another generation.
@MainActor
@Observable
final class SolarSystemSession {
    struct Scope: Equatable {
        let siteID: String
        let generation: Int
    }

    private(set) var scope: Scope?
    private(set) var record: SolarLayoutRecord?
    private var revision = 0

    func load(
        scope: Scope,
        read: () async -> SolarLayoutRecord?,
        refresh: () async -> Void
    ) async {
        guard !Task.isCancelled else { return }
        if self.scope != scope {
            self.scope = scope
            record = nil
        }
        revision += 1
        let token = revision
        let cached = await read()
        guard token == revision, !Task.isCancelled else { return }
        record = cached
        await refresh()
        guard token == revision, !Task.isCancelled else { return }
        let latest = await read()
        guard token == revision, !Task.isCancelled else { return }
        record = latest
    }

    /// A completed write supersedes any cached or revalidated read still in flight.
    func save(
        scope: Scope,
        isCurrent: () -> Bool,
        write: () async -> Bool,
        read: () async -> SolarLayoutRecord?,
        refreshAnalysis: () async -> Void
    ) async -> Bool {
        guard scope == self.scope, isCurrent(), await write() else { return false }
        guard scope == self.scope, isCurrent() else { return false }
        revision += 1
        let token = revision
        let latest = await read()
        guard scope == self.scope, isCurrent() else { return false }
        if token == revision { record = latest }
        await refreshAnalysis()
        return true
    }
}
