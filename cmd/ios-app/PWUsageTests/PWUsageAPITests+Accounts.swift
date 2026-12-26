import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

extension PWUsageAPITests {
    @Test("Activity preference follows the account across sign-ins, never a missing or malformed cookie")
    func activityAccountScope() throws {
        func install(_ value: String) throws {
            cookieStorage.setCookie(try #require(HTTPCookie(properties: [
                .domain: "pwusage.test", .path: "/", .name: "site_auth", .value: value
            ])))
        }
        #expect(api.activityAccount == nil)
        try install("invalid")
        #expect(api.activityAccount == nil)
        try install("header.eyJzdWIiOiJhIn0.signature")
        let first = try #require(api.activityAccount)
        try install("header.eyJzdWIiOiJhIiwic2lkIjoiMiJ9.signature")
        #expect(api.activityAccount == first)
        try install("header.eyJzdWIiOiJiIn0.signature")
        #expect(try #require(api.activityAccount) != first)
    }

    private func recordRequest(
        status: Int = 200, body: String = "{}", headers: [String: String] = [:]
    ) -> RequestRecorder {
        let recorder = RequestRecorder()
        StubURLProtocol.requestHandler = { request in
            recorder.record(request, body: (try? Self.bodyData(from: request)) ?? Data())
            return (try Self.fillResponse(request, status: status, headers: headers), Data(body.utf8))
        }
        return recorder
    }

    private func sentJSON(_ recorder: RequestRecorder) throws -> [String: Any] {
        try #require(try JSONSerialization.jsonObject(with: recorder.body) as? [String: Any])
    }

    @Test("The auth gate reads the status and the accounts header")
    func authStatusReadsHeaderAndBody() async throws {
        let recorder = recordRequest(
            status: 401, body: #"{"reason":"sign-in","passkeys":true}"#, headers: ["X-Accounts-Sign-In": "on"])
        let status = try await api.authStatus()
        #expect(status == AuthStatus(gate: .signIn(passkeysAvailable: true), accountsSignIn: true))
        #expect(recorder.request?.httpMethod == "GET")
        #expect(recorder.request?.url?.path == "/api/auth/status")
    }

    @Test("A signed-out status maps to a gate without throwing sign-in required")
    func authGateMapsSignedOutWithoutThrowing() async throws {
        _ = recordRequest(status: 401, body: #"{"reason":"sign-in"}"#)
        let status = try await api.authStatus()
        #expect(status == AuthStatus(gate: .teslaSignIn, accountsSignIn: false))
    }

    @Test("A tesla reconnect status maps to the reconnect gate")
    func authStatusMapsConflict() async throws {
        _ = recordRequest(status: 409, body: #"{"reason":"tesla-connect"}"#, headers: ["X-Accounts-Sign-In": "on"])
        #expect(try await api.authStatus()?.gate == .connectTesla)
    }

    @Test("A status the gate does not know is nil and a required update still surfaces")
    func authStatusUnknownAndUpdateRequired() async throws {
        _ = recordRequest(status: 503)
        #expect(try await api.authStatus() == nil)
        _ = recordRequest(status: 426, body: "{}")
        await #expect(throws: PWUsageAPIError.self) { _ = try await api.authStatus() }
    }

    @Test("Starting an email sign-in posts the address and returns the challenge id")
    func startEmailSignInTransport() async throws {
        let recorder = recordRequest(body: #"{"challengeId":"abc"}"#)
        let id = try await api.startEmailSignIn(email: "a@example.com")
        #expect(id == "abc")
        #expect(recorder.request?.httpMethod == "POST")
        #expect(recorder.request?.url?.path == "/api/auth/email/start")
        #expect(recorder.request?.value(forHTTPHeaderField: "Content-Type") == "application/json")
        #expect(try sentJSON(recorder)["email"] as? String == "a@example.com")
    }

    @Test("Verifying an email sign-in posts the challenge id and code")
    func verifyEmailSignInTransport() async throws {
        let recorder = recordRequest(body: #"{"next":"/account","offerPasskey":true}"#)
        let offerPasskey = try await api.verifyEmailSignIn(challengeID: "abc", code: "123456")
        #expect(offerPasskey)
        #expect(recorder.request?.httpMethod == "POST")
        #expect(recorder.request?.url?.path == "/api/auth/email/verify")
        let sent = try sentJSON(recorder)
        #expect(sent["challengeId"] as? String == "abc")
        #expect(sent["code"] as? String == "123456")
    }

    @Test("A sign-in without the offer flag, or with it false, offers no passkey")
    func verifyEmailSignInWithoutOffer() async throws {
        _ = recordRequest(body: #"{"next":"/account","offerPasskey":false}"#)
        #expect(try await api.verifyEmailSignIn(challengeID: "abc", code: "123456") == false)
        _ = recordRequest(body: #"{"next":"/account"}"#)
        #expect(try await api.verifyEmailSignIn(challengeID: "abc", code: "123456") == false)
    }

    @Test("Confirming an email uses the account routes")
    func emailConfirmationTransport() async throws {
        var recorder = recordRequest(body: #"{"challengeId":"xyz"}"#)
        #expect(try await api.startEmailConfirmation(email: "a@example.com") == "xyz")
        #expect(recorder.request?.url?.path == "/api/account/email")
        #expect(try sentJSON(recorder)["email"] as? String == "a@example.com")

        recorder = recordRequest(body: #"{"next":"/account"}"#)
        try await api.verifyEmailConfirmation(challengeID: "xyz", code: "654321")
        #expect(recorder.request?.url?.path == "/api/account/email/verify")
        #expect(try sentJSON(recorder)["challengeId"] as? String == "xyz")
        #expect(try sentJSON(recorder)["code"] as? String == "654321")
    }

    @Test("Account reads fresh passkey counts and distinguishes unavailable hosts from errors")
    func accountPasskeys() async throws {
        let body = #"{"passkeys":[{"id":"a","createdAt":"2026-12-21T00:00:00.000Z","lastUsedAt":null}]}"#
        let recorder = recordRequest(body: body)
        #expect(try await api.passkeySummaries()?.first?.id == "a")
        #expect(recorder.request?.url?.path == "/api/account/passkeys")
        #expect(recorder.request?.httpMethod == "GET")
        _ = recordRequest(body: #"{"passkeys":[]}"#)
        #expect(try await api.passkeySummaries() == [])
        _ = recordRequest(status: 404)
        #expect(try await api.passkeySummaries() == nil)
        _ = recordRequest(status: 401)
        await #expect(throws: AccountsAPIError.rejected(statusCode: 401)) { try await api.passkeySummaries() }
    }

    @Test("Account actions use the signed-in account, preserve the Battery Saver refusal and reject unsafe IDs")
    func accountManagement() async throws {
        let body = #"{"email":"me@example.test","verified":true,"tesla":"connected"}"#
        var recorder = recordRequest(body: body)
        let details = try await api.accountDetails()
        #expect(details == AccountDetails(email: "me@example.test", verified: true, tesla: .connected))
        #expect(recorder.request?.url?.path == "/api/account")
        recorder = recordRequest(status: 204)
        try await api.removePasskey(id: "abcd-_123")
        #expect(recorder.request?.httpMethod == "DELETE")
        #expect(recorder.request?.url?.path == "/api/account/passkeys/abcd-_123")
        await #expect(throws: PWUsageAPIError.invalidResponse) { try await api.removePasskey(id: "../oops") }
        recorder = recordRequest(status: 423, body: #"{"error":"battery_saver_active"}"#)
        await #expect(throws: AccountsAPIError.rejected(statusCode: 423)) { try await api.disconnectTesla() }
        #expect(recorder.request?.httpMethod == "POST")
        #expect(recorder.request?.url?.path == "/api/account/tesla/disconnect")
        _ = recordRequest(status: 204)
        try await api.disconnectTesla()
    }

    @Test("Passkey options come back as the raw JSON and responses are posted verbatim")
    func passkeyTransport() async throws {
        var recorder = recordRequest(body: #"{"challenge":"c"}"#)
        let options = try await api.passkeySignInOptions()
        #expect(String(data: options, encoding: .utf8) == #"{"challenge":"c"}"#)
        #expect(recorder.request?.httpMethod == "POST")
        #expect(recorder.request?.url?.path == "/api/auth/passkey/options")

        let answer = Data(#"{"id":"cred"}"#.utf8)
        recorder = recordRequest(body: #"{"next":"/account"}"#)
        try await api.verifyPasskeySignIn(answer)
        #expect(recorder.request?.url?.path == "/api/auth/passkey/verify")
        #expect(recorder.body == answer)
        #expect(recorder.request?.value(forHTTPHeaderField: "Content-Type") == "application/json")

        recorder = recordRequest(body: #"{"challenge":"r"}"#)
        _ = try await api.passkeyRegistrationOptions()
        #expect(recorder.request?.url?.path == "/api/account/passkeys/registration-options")

        recorder = recordRequest(body: #"{"id":"p"}"#)
        try await api.registerPasskey(answer)
        #expect(recorder.request?.url?.path == "/api/account/passkeys/registration")
        #expect(recorder.body == answer)
    }

    @Test("The connect ticket is the ticket field of the response")
    func connectTicketTransport() async throws {
        let recorder = recordRequest(body: #"{"ticket":"tkt"}"#)
        #expect(try await api.connectTicket() == "tkt")
        #expect(recorder.request?.httpMethod == "POST")
        #expect(recorder.request?.url?.path == "/api/mobile/connect-ticket")
    }

    @Test("A rate limit carries the date the server named")
    func retryLaterCarriesTheDate() async throws {
        let body = #"{"error":"retry_later","reason":"rate_limited","retryAfter":"2026-12-15T10:00:30.500Z"}"#
        _ = recordRequest(status: 429, body: body)
        let expected = try #require(ISO8601DateFormatter.accountsFractional.date(from: "2026-12-15T10:00:30.500Z"))
        await #expect(throws: AccountsAPIError.retryLater(expected)) {
            _ = try await api.startEmailSignIn(email: "a@example.com")
        }
    }

    @Test("A wrong code maps to wrong code and the other server reasons keep their meaning")
    func wrongCodeMapsToWrongCode() async throws {
        let cases: KeyValuePairs<String, AccountsAPIError> = [
            "bad_secret": .wrongCode, "invalid": .wrongCode,
            "expired": .expired, "used": .expired,
            "too_many_attempts": .tooManyAttempts,
            "invalid_email": .invalidEmail,
            "tesla_email_of_other_account": .emailInUse,
            "email_in_use": .emailInUse,
            "temporarily_unavailable": .unavailable,
            "passkey_failed": .rejected(statusCode: 400),
            "unauthorized": .rejected(statusCode: 400)
        ]
        for (reason, expected) in cases {
            _ = recordRequest(status: 400, body: #"{"error":"\#(reason)"}"#)
            await #expect(throws: expected) {
                try await api.verifyEmailSignIn(challengeID: "abc", code: "123456")
            }
        }
    }

    @Test("Requests send no Origin header")
    func requestsSendNoOriginHeader() async throws {
        let recorder = recordRequest(body: #"{"challengeId":"abc","ticket":"t"}"#)
        _ = try await api.startEmailSignIn(email: "a@example.com")
        #expect(recorder.request?.value(forHTTPHeaderField: "Origin") == nil)
        #expect(recorder.request?.value(forHTTPHeaderField: "Sec-Fetch-Site") == nil)
        _ = try await api.connectTicket()
        #expect(recorder.request?.value(forHTTPHeaderField: "Origin") == nil)
    }
}

final class RequestRecorder: @unchecked Sendable {
    private let lock = NSLock()
    private var _request: URLRequest?
    private var _body = Data()

    var request: URLRequest? { lock.withLock { _request } }
    var body: Data { lock.withLock { _body } }

    func record(_ request: URLRequest, body: Data) {
        lock.withLock {
            _request = request
            _body = body
        }
    }
}
