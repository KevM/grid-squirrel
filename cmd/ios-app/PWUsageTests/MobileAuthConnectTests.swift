import AuthenticationServices
import Foundation
@testable import PWUsage
import Testing

extension MobileAuthServiceTests {
    private func loginQuery(_ url: URL?) throws -> [String: String] {
        let components = try #require(url.flatMap { URLComponents(url: $0, resolvingAgainstBaseURL: false) })
        return Dictionary(uniqueKeysWithValues: (components.queryItems ?? []).map { ($0.name, $0.value ?? "") })
    }

    @Test("Connect Tesla puts the ticket on the login URL")
    func testConnectURLCarriesTheTicket() async throws {
        let service = try makeService()
        let task = Task { try await service.connectTesla(ticket: "ticket-abc") }
        try #require(await waitUpTo { fakeSession.startCount == 1 })

        let query = try loginQuery(fakeSession.configuredURLs.first)
        #expect(query["connect_ticket"] == "ticket-abc")
        #expect(query["mobile_challenge"] != nil)
        #expect(query["mobile_state"] != nil)

        let state = try #require(Self.pendingState(in: fakeSession.configuredURLs.first))
        fakeSession.complete(url: try Self.callbackURL(code: "opaque", state: state))
        try await Self.boundedValue(of: task)
        #expect(service.isAuthenticated)
    }

    @Test("A paused home does not prevent sign-in to another home")
    func testPartialConnectionNotice() async throws {
        let service = try makeService()
        let task = Task { try await service.signIn() }
        try #require(await waitUpTo { fakeSession.startCount == 1 })
        let query = try loginQuery(fakeSession.configuredURLs.first)
        #expect(query["archive_notice"] == "1")
        let state = try #require(Self.pendingState(in: fakeSession.configuredURLs.first))
        let url = try Self.callbackURL(code: "opaque", state: state)
        fakeSession.complete(url: url.appending(queryItems: [URLQueryItem(name: "notice", value: "archive_pending")]))
        try await Self.boundedValue(of: task)
        #expect(service.isAuthenticated)
        #expect(service.hasPausedHome)
    }

    @Test("Plain sign-in sends no ticket")
    func testSignInURLHasNoTicket() async throws {
        let service = try makeService()
        let task = Task { try await service.signIn() }
        try #require(await waitUpTo { fakeSession.startCount == 1 })

        #expect(try loginQuery(fakeSession.configuredURLs.first)["connect_ticket"] == nil)
        fakeSession.complete(error: ASWebAuthenticationSessionError(.canceledLogin))
        await #expect(throws: (any Error).self) { try await task.value }
    }

    @Test("A connect refusal callback maps its reason", arguments: [
        ("owned_by_confirmed_account", ConnectRefusal.ownedByConfirmedAccount),
        ("signed_in_account_not_empty", .signedInAccountNotEmpty),
        ("resolved_account_inactive", .resolvedAccountInactive),
        ("no_energy_products", .noEnergyProducts),
        ("archive_pending", .archivePending),
        ("identity_conflict", .identityConflict)
    ])
    func testConnectRefusedCallbackMapsTheReason(reason: String, expected: ConnectRefusal) async throws {
        let service = try makeService()
        let task = Task { try await service.connectTesla(ticket: "t") }
        try #require(await waitUpTo { fakeSession.startCount == 1 })
        let state = try #require(Self.pendingState(in: fakeSession.configuredURLs.first))
        fakeSession.complete(url: URL(
            string: "pwusage://auth/callback?error=connect_refused&reason=\(reason)&state=\(state)"))

        await #expect(throws: MobileAuthService.AuthError.connectRefused(expected)) { try await task.value }
        #expect(fakeAPI.exchanges.isEmpty)
    }

    @Test("A connect refusal with an unknown reason is a plain rejection")
    func testUnknownRefusalReasonIsRejected() async throws {
        let service = try makeService()
        let task = Task { try await service.connectTesla(ticket: "t") }
        try #require(await waitUpTo { fakeSession.startCount == 1 })
        let state = try #require(Self.pendingState(in: fakeSession.configuredURLs.first))
        fakeSession.complete(url: URL(
            string: "pwusage://auth/callback?error=connect_refused&reason=nope&state=\(state)"))

        await #expect(throws: MobileAuthService.AuthError.serverRejectedLogin) { try await task.value }
    }

    @Test("connect_unavailable maps to its own error")
    func testConnectUnavailableCallbackMaps() async throws {
        let service = try makeService()
        let task = Task { try await service.connectTesla(ticket: "t") }
        try #require(await waitUpTo { fakeSession.startCount == 1 })
        let state = try #require(Self.pendingState(in: fakeSession.configuredURLs.first))
        fakeSession.complete(url: URL(string: "pwusage://auth/callback?error=connect_unavailable&state=\(state)"))

        await #expect(throws: MobileAuthService.AuthError.connectUnavailable) { try await task.value }
    }
    @Test("account_sign_in_required maps to its own error")
    func testAccountSignInRequiredCallbackMaps() async throws {
        let service = try makeService()
        let task = Task { try await service.signIn() }
        try #require(await waitUpTo { fakeSession.startCount == 1 })
        let state = try #require(Self.pendingState(in: fakeSession.configuredURLs.first))
        fakeSession.complete(url: URL(string: "pwusage://auth/callback?error=account_sign_in_required&state=\(state)"))

        await #expect(throws: MobileAuthService.AuthError.accountSignInRequired) { try await task.value }
        #expect(!service.isAuthenticated)
    }
}

struct ConnectRefusalTests {
    @Test("Refusal copy mirrors the web, without a masked email")
    func refusalCopy() {
        #expect(ConnectRefusal.ownedByConfirmedAccount.message
            == "This Tesla account is already connected to another Grid Squirrel account. "
            + "Sign in with that account's email, or have the owner invite you in the Tesla app.")
        #expect(ConnectRefusal.signedInAccountNotEmpty.message
            == "Your account is already connected to a different Tesla account.")
        #expect(ConnectRefusal.resolvedAccountInactive.message
            == "This Tesla account's Grid Squirrel account is closed. Contact support to reopen it.")
        #expect(ConnectRefusal.identityConflict.message
            == "We couldn't connect this Tesla account. Contact support for help.")
        #expect(ConnectRefusal.noEnergyProducts.message
            == "Tesla sign-in succeeded, but this account has no Powerwall or other Tesla Energy site yet. "
            + "We have not saved anything about this account.")
    }
}
