import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

@MainActor
@Suite("Connections settings model")
struct ConnectionsSettingsModelTests {
    private let app = MobileConnection.fixture(id: "a", kind: .app)
    private let token = MobileConnection.fixture(id: "t", kind: .token)

    @Test("Loaded connections split into AI apps and tokens")
    func splitsAppsAndTokens() async {
        let model = ConnectionsSettingsModel(siteID: "s", api: FakeConnectionsAPI(connections: [app, token]))
        #expect(model.connections == .loading)
        #expect(model.footer == "Loading connections…")
        await model.load()
        #expect(model.apps == [app])
        #expect(model.footer == nil)
        #expect(model.tokens == [token])
    }

    @Test("A first load that fails says so; a later failure keeps the list")
    func loadFailure() async {
        let api = FakeConnectionsAPI(connections: [app])
        api.failure = URLError(.notConnectedToInternet)
        let model = ConnectionsSettingsModel(siteID: "s", api: api)
        await model.load()
        #expect(model.connections == .failed)
        #expect(model.footer == "Couldn’t load connections.")
        api.failure = nil
        await model.load()
        #expect(model.connections == .loaded([app]))
        api.failure = URLError(.timedOut)
        await model.load()
        #expect(model.connections == .loaded([app]))
    }

    @Test("Typing and submission share the same character limit, including emoji")
    func nameLimit() async {
        let api = FakeConnectionsAPI(connections: [])
        let model = ConnectionsSettingsModel(siteID: "s", api: api)
        await model.load()
        let name = String(repeating: "a", count: 79) + "👩🏽‍💻"
        model.tokenName = name + "x"
        #expect(model.tokenName == name)
        await model.createToken()
        #expect(api.createdNames == [name])
    }

    @Test("Copy feedback belongs only to the most recent address or token")
    func copyFeedback() {
        let model = ConnectionsSettingsModel(siteID: "s", api: FakeConnectionsAPI(connections: []))
        model.copied = .token(id: "old")
        #expect(model.copyTitle(for: .token(id: "old")) == "Copied")
        #expect(model.copyTitle(for: .token(id: "new")) == "Copy Token")
        #expect(model.copyTitle(for: .mcpAddress) == "Copy Address")
        model.copied = .mcpAddress
        #expect(model.copyTitle(for: .mcpAddress) == "Copied")
        #expect(model.copyTitle(for: .token(id: "old")) == "Copy Token")
    }

    @Test("A created token is listed first, shown once, and the name clears")
    func createsToken() async {
        let api = FakeConnectionsAPI(connections: [token])
        let model = ConnectionsSettingsModel(siteID: "site-1", api: api)
        await model.load()
        #expect(!model.canCreateToken)
        model.tokenName = "  Script  "
        #expect(model.canCreateToken)
        await model.createToken()
        #expect(api.createdNames == ["Script"])
        #expect(model.tokens.map(\.id) == ["new", "t"])
        #expect(model.createdToken == .init(id: "new", value: "pwu_int_secret"))
        #expect(model.tokenName.isEmpty)
    }

    @Test("A token a refresh already listed is not listed twice")
    func createdTokenNotDuplicated() async {
        let api = FakeConnectionsAPI(connections: [.fixture(id: "new", kind: .token)])
        let model = ConnectionsSettingsModel(siteID: "s", api: api)
        await model.load()
        model.tokenName = "Script"
        await model.createToken()
        #expect(model.tokens.map(\.id) == ["new"])
        #expect(model.createdToken?.id == "new")
    }

    @Test("A refused token shows the server's message")
    func refusedToken() async {
        let api = FakeConnectionsAPI(connections: [])
        let model = ConnectionsSettingsModel(siteID: "s", api: api)
        await model.load()
        api.failure = PWUsageAPIError.requestRejected(statusCode: 409, message: "Revoke one first.")
        model.tokenName = "Script"
        await model.createToken()
        #expect(model.errorMessage == "Revoke one first.")
        #expect(model.createdToken == nil)
        #expect(model.tokenName == "Script")
    }

    @Test("Revoking removes the connection and hides its just-created token")
    func revokes() async {
        let api = FakeConnectionsAPI(connections: [app])
        let model = ConnectionsSettingsModel(siteID: "s", api: api)
        await model.load()
        model.tokenName = "Script"
        await model.createToken()
        let created = model.tokens[0]
        await model.revoke(created)
        #expect(api.revokedIDs == ["new"])
        #expect(model.tokens.isEmpty)
        #expect(model.createdToken == nil)
        #expect(model.apps == [app])
    }

    @Test("A failed revoke keeps the connection and says so")
    func revokeFailure() async {
        let api = FakeConnectionsAPI(connections: [app])
        let model = ConnectionsSettingsModel(siteID: "s", api: api)
        await model.load()
        api.failure = URLError(.timedOut)
        await model.revoke(app)
        #expect(model.apps == [app])
        #expect(model.errorMessage == "Couldn’t revoke this connection.")
    }

    @Test("A refresh that read before a mutation does not undo it")
    func staleRefreshKeepsMutation() async throws {
        let api = FakeConnectionsAPI(connections: [app])
        let model = ConnectionsSettingsModel(siteID: "s", api: api)
        await model.load()
        api.holdsFetch = true
        let refresh = Task { await model.load() }
        try await eventually { api.heldFetchCount == 1 }
        model.tokenName = "Script"
        await model.createToken()
        await model.revoke(app)
        api.releaseFetch()
        await refresh.value
        #expect(model.tokens.map(\.id) == ["new"])
        #expect(model.apps.isEmpty)
        #expect(model.createdToken?.id == "new")
    }

    @Test("Sign out everywhere reports whether the server confirmed it")
    func signOutEverywhere() async {
        let api = FakeConnectionsAPI(connections: [])
        let model = ConnectionsSettingsModel(siteID: "s", api: api)
        #expect(await model.signOutEverywhere())
        api.failure = URLError(.notConnectedToInternet)
        #expect(await !model.signOutEverywhere())
        #expect(model.errorMessage == "Couldn’t sign out everywhere. Try again.")
    }
}

extension MobileConnection {
    static func fixture(
        id: String, kind: Kind, publisherHost: String? = nil, lastUsedAt: Date? = nil, siteCount: Int = 1
    ) -> MobileConnection {
        MobileConnection(id: id, kind: kind, clientName: "Client \(id)",
                         createdAt: Date(timeIntervalSince1970: 1_793_534_400),
                         lastUsedAt: lastUsedAt, siteCount: siteCount, publisherHost: publisherHost)
    }
}

private final class FakeConnectionsAPI: MobileConnectionsAPI, @unchecked Sendable {
    let origin = URL(string: "https://pwusage.test")!
    private let lock = NSLock()
    private var storedFailure: (any Error)?
    private var storedCreatedNames: [String] = []
    private var storedRevokedIDs: [String] = []
    private var storedHoldsFetch = false
    private var storedHeldFetches: [CheckedContinuation<Void, Never>] = []
    private let connections: [MobileConnection]

    init(connections: [MobileConnection]) {
        self.connections = connections
    }

    var failure: (any Error)? {
        get { lock.withLock { storedFailure } }
        set { lock.withLock { storedFailure = newValue } }
    }

    var createdNames: [String] { lock.withLock { storedCreatedNames } }
    var revokedIDs: [String] { lock.withLock { storedRevokedIDs } }

    /// While true, fetches wait for `releaseFetch()` and then answer with the list as it was.
    var holdsFetch: Bool {
        get { lock.withLock { storedHoldsFetch } }
        set { lock.withLock { storedHoldsFetch = newValue } }
    }

    var heldFetchCount: Int { lock.withLock { storedHeldFetches.count } }

    func releaseFetch() {
        let held = lock.withLock {
            defer { storedHeldFetches = [] }
            return storedHeldFetches
        }
        held.forEach { $0.resume() }
    }

    func fetchConnections(siteID _: String) async throws -> [MobileConnection] {
        if let failure { throw failure }
        let snapshot = connections
        if holdsFetch {
            await withCheckedContinuation { continuation in
                lock.withLock { storedHeldFetches.append(continuation) }
            }
        }
        return snapshot
    }

    func createIntegrationToken(siteID _: String, name: String) async throws -> CreatedIntegrationToken {
        if let failure { throw failure }
        lock.withLock { storedCreatedNames.append(name) }
        return CreatedIntegrationToken(grant: .fixture(id: "new", kind: .token), token: "pwu_int_secret")
    }

    func revokeConnection(id: String) async throws {
        if let failure { throw failure }
        lock.withLock { storedRevokedIDs.append(id) }
    }

    func signOutEverywhere() async throws {
        if let failure { throw failure }
    }
}
