import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

extension PWUsageAppModelTests {
    @Test("Disconnect hides saved data until the account and Home are both verified",
          arguments: ["kept", "removed", "unknown", "email"])
    func disconnectedHome(outcome: String) async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = SiteStore(fileURL: folder.appendingPathComponent("sites"))
        let api = ApplicationAPISpy(sites: [Self.site("home")])
        let ready = AuthStatus(gate: .ready, accountsSignIn: true)
        let accounts = AccountsAPIGateFake([ready])
        let model = PWUsageAppModel(configuration: try Self.makeConfiguration(), api: api,
                                    userDefaults: makeDefaults(), siteStore: store, accountsAPI: accounts)
        await model.bootstrap()
        let scope = try #require(model.accountScopeID)
        store.storePower(try await api.fetchLivePower(siteID: "home"), at: Date())
        if outcome == "removed" { api.sites = [Self.site("other")] }
        accounts.holdStatuses = true
        let disconnect = Task { await model.teslaDisconnected(scope: scope) }
        try await waitUntil { accounts.heldStatusCount == 1 }
        #expect(model.coordinator == nil)
        #expect(store.accessFile.read() == nil)
        #expect(store.accessFile.readLocked() != nil)
        accounts.holdStatuses = false
        let status = outcome == "email" ? AuthStatus(gate: .confirmEmail, accountsSignIn: true) : ready
        accounts.resumeStatus(0, with: outcome == "unknown" ? nil : status)
        await disconnect.value

        switch outcome {
        case "kept":
            #expect(model.canBrowseSavedHome)
            #expect(model.accountScopeID == scope)
            #expect(store.power(siteID: "home") != nil)
        case "removed":
            #expect(model.selectedSiteID == "other")
            #expect(store.power(siteID: "home") == nil)
        case "email":
            #expect(model.screenState == .accountGate(.confirmEmail))
            #expect(!model.canBrowseSavedHome)
        default:
            #expect(model.screenState == .unavailable)
            #expect(store.accessFile.read() == nil)
        }
    }

    @Test("A Tesla error rechecks the selected Home even when the account is ready",
          arguments: [true, false])
    func reconnectWhileBrowsing(kept: Bool) async throws {
        let api = ApplicationAPISpy(sites: [Self.site("home")])
        let accounts = AccountsAPIGateFake([AuthStatus(gate: .ready, accountsSignIn: true)])
        let model = PWUsageAppModel(configuration: try Self.makeConfiguration(), api: api,
                                    userDefaults: makeDefaults(), accountsAPI: accounts)
        await model.bootstrap()
        let dashboard = try #require(model.coordinator)
        let count = api.siteFetchCount
        if !kept { api.sites = [Self.site("other")] }
        dashboard.requiresTeslaReconnect = true
        try await waitUntil { api.siteFetchCount > count && model.screenState == .signedIn
            && model.selectedSiteID == (kept ? "home" : "other") }
        #expect((model.coordinator === dashboard) == kept)
        if kept {
            #expect(model.canBrowseSavedHome)
            #expect(dashboard.requiresTeslaReconnect)
        }
    }
}
