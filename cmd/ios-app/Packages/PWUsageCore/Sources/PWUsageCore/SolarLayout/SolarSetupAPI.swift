import Foundation

/// What a read or write of the server's solar setup answered.
public enum SolarSystemFetch: Equatable, Sendable {
    /// The server's copy still matches the `If-None-Match` the app sent.
    case notModified
    /// The decoded body, its raw bytes for the on-device cache, and the `ETag` to send back verbatim.
    case body(ServerSolarSystem, data: Data, etag: String?)
}

/// The answer to an onboarding nudge.
public enum SolarSetupNudge: Equatable, Sendable {
    case accepted
    case rateLimited(retryAfter: TimeInterval)
}

/// The server's per-site solar setup routes: location, manual layout and onboarding progress.
/// Writes never answer `.notModified`.
public protocol SolarSetupAPI: Sendable {
    func fetchSolarSystem(siteID: String, etag: String?, acknowledgingReveal: Bool) async throws -> SolarSystemFetch
    func saveLocation(_ location: SolarHomeLocation, siteID: String) async throws -> SolarSystemFetch
    func saveManualLayout(_ layout: ServerManualLayout, siteID: String) async throws -> SolarSystemFetch
    func clearManualLayout(siteID: String) async throws -> SolarSystemFetch
    func nudgeOnboarding(siteID: String) async throws -> SolarSetupNudge
    func restartOnboarding(siteID: String) async throws -> SolarSystemFetch
}
