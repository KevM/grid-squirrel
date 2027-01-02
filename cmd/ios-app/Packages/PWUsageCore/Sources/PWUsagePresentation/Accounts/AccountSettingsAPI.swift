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
