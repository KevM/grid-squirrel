import Foundation
import PWUsageCore

struct AccountDetails: Decodable, Sendable, Equatable {
    enum TeslaStatus: String, Decodable, Sendable { case connected, disconnected, reconnect }
    let email: String?
    let verified: Bool
    let tesla: TeslaStatus
    var memberSince: Double?
    var powerwalls: [String: Powerwall]?

    struct Powerwall: Decodable, Sendable, Equatable {
        let count: Int?
        let model: String?
        let installed: String?
        let systemDate: String?
    }
}

struct AccountPasskey: Identifiable, Decodable, Equatable, Sendable {
    let id: String
    let createdAt: Date
    let lastUsedAt: Date?
}

protocol AccountSettingsAPI: Sendable {
    func accountDetails() async throws -> AccountDetails
    func passkeySummaries() async throws -> [AccountPasskey]?
    func removePasskey(id: String) async throws
    func disconnectTesla() async throws
    func signOutEverywhere() async throws
}

extension PWUsageAPI: AccountSettingsAPI {
    func accountDetails() async throws -> AccountDetails {
        let request = URLRequest(url: try makeURL(path: "/api/account"), cachePolicy: .reloadIgnoringLocalCacheData)
        let (data, http) = try await transport.send(request)
        guard http.statusCode == 200 else { throw Self.accountsError(http.statusCode, data: data) }
        return try JSONDecoder().decode(AccountDetails.self, from: data)
    }

    func passkeySummaries() async throws -> [AccountPasskey]? {
        struct Listing: Decodable { let passkeys: [AccountPasskey] }
        let request = URLRequest(url: try makeURL(path: "/api/account/passkeys"),
                                 cachePolicy: .reloadIgnoringLocalCacheData)
        let (data, http) = try await transport.send(request)
        if http.statusCode == 404 { return nil }
        guard http.statusCode == 200 else { throw Self.accountsError(http.statusCode, data: data) }
        return try MobileContractDecoder.make().decode(Listing.self, from: data).passkeys
    }

    func removePasskey(id: String) async throws {
        // Credential IDs are one base64url path segment.
        guard id.wholeMatch(of: /[A-Za-z0-9_-]+/) != nil else { throw PWUsageAPIError.invalidResponse }
        var request = URLRequest(url: try makeURL(path: "/api/account/passkeys/\(id)"))
        request.httpMethod = "DELETE"
        let (data, http) = try await transport.send(request)
        guard http.statusCode == 204 else { throw Self.accountsError(http.statusCode, data: data) }
    }

    func disconnectTesla() async throws {
        var request = URLRequest(url: try makeURL(path: "/api/account/tesla/disconnect"))
        request.httpMethod = "POST"
        let (data, http) = try await transport.send(request)
        // The server also confirms an already-disconnected account with 409.
        guard http.statusCode == 204 || http.statusCode == 409 else {
            throw Self.accountsError(http.statusCode, data: data)
        }
    }
}
