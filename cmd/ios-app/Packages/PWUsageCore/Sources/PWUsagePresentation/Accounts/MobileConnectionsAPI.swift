import Foundation
import PWUsageCore

/// The connections routes the web Connections page uses: AI apps and billing integration tokens
/// that can read a home's data, plus sign out everywhere.
protocol MobileConnectionsAPI: Sendable {
    /// The pwusage server, for the MCP address and the integration token example.
    var origin: URL { get }
    /// Editable connections and the names of other members’ integrations.
    func connectionSummary(siteID: String) async throws -> MobileConnectionsResponse
    func fetchConnections(siteID: String) async throws -> [MobileConnection]
    /// Creates a billing integration token. The raw token is in this answer only.
    func createIntegrationToken(siteID: String, name: String) async throws -> CreatedIntegrationToken
    /// Disconnects an app or revokes a token. One already gone counts as revoked.
    func revokeConnection(id: String) async throws
    /// Ends every session, disconnects every connected app and revokes every integration token.
    func signOutEverywhere() async throws
}

extension MobileConnectionsAPI {
    func connectionSummary(siteID: String) async throws -> MobileConnectionsResponse {
        MobileConnectionsResponse(grants: try await fetchConnections(siteID: siteID))
    }
}
