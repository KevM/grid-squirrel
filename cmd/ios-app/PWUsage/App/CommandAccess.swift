import Foundation

/// A cached home never authorizes a write. The same session must still be active
/// when the fresh list arrives, even if the next account owns the same home.
@MainActor
enum CommandAccess {
    static func verify(
        siteID: String,
        isCurrent: () -> Bool,
        fetchSites: () async throws -> Set<String>,
        previouslyAuthorized: Set<String>,
        revoked: () async -> Void
    ) async throws {
        guard !Task.isCancelled, isCurrent() else { throw CancellationError() }
        let sites = try await fetchSites()
        guard !Task.isCancelled, isCurrent() else { throw CancellationError() }
        guard previouslyAuthorized.isSubset(of: sites) else {
            await revoked()
            throw CancellationError()
        }
        guard sites.contains(siteID) else { throw CancellationError() }
    }
}
