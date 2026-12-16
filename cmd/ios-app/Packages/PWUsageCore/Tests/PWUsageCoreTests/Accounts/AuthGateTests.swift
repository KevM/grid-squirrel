import Foundation
@testable import PWUsageCore
import Testing

@Suite("Sign-in gate from /api/auth/status")
struct AuthGateTests {
    private static func body(_ json: String) -> Data {
        Data(json.utf8)
    }

    // MARK: Accounts switch off

    @Test("Switch off: 204 is ready")
    func testSwitchOffReadyIsReady() {
        #expect(AuthGate.from(statusCode: 204, body: nil, accountsSignIn: false) == .ready)
    }

    @Test("Switch off: signed-out 401 is Tesla sign-in, with the reason the server still sends")
    func testSwitchOffSignedOutIsTeslaSignIn() {
        let json = #"{"error":"Unauthorized","reason":"signed-out"}"#
        #expect(AuthGate.from(statusCode: 401, body: Self.body(json), accountsSignIn: false) == .teslaSignIn)
    }

    @Test("Switch off: 401 without a body is Tesla sign-in")
    func testSwitchOffUnauthorizedWithoutBodyIsTeslaSignIn() {
        #expect(AuthGate.from(statusCode: 401, body: nil, accountsSignIn: false) == .teslaSignIn)
    }

    @Test("Switch off: any 409 is reconnect Tesla")
    func testSwitchOffConflictIsReconnectTesla() {
        #expect(AuthGate.from(statusCode: 409, body: nil, accountsSignIn: false) == .reconnectTesla)
        let json = #"{"error":"Conflict","reason":"tesla-reconnect"}"#
        #expect(AuthGate.from(statusCode: 409, body: Self.body(json), accountsSignIn: false) == .reconnectTesla)
    }

    // MARK: Accounts switch on

    @Test("Switch on: 204 is ready")
    func testSwitchOnReadyIsReady() {
        #expect(AuthGate.from(statusCode: 204, body: nil, accountsSignIn: true) == .ready)
    }

    @Test("Switch on: 401 offers passkeys when the server says they are available")
    func testSwitchOnSignInWithPasskeys() {
        let json = #"{"error":"Unauthorized","reason":"signed-out","passkeys":true}"#
        #expect(AuthGate.from(statusCode: 401, body: Self.body(json), accountsSignIn: true)
            == .signIn(passkeysAvailable: true))
    }

    @Test("Switch on: 401 without the passkeys flag offers the email code only")
    func testSwitchOnSignInWithoutPasskeys() {
        let json = #"{"error":"Unauthorized","reason":"signed-out"}"#
        #expect(AuthGate.from(statusCode: 401, body: Self.body(json), accountsSignIn: true)
            == .signIn(passkeysAvailable: false))
    }

    @Test("Switch on: 401 with no body still offers sign-in without passkeys")
    func testSwitchOnSignInWithoutBody() {
        #expect(AuthGate.from(statusCode: 401, body: nil, accountsSignIn: true)
            == .signIn(passkeysAvailable: false))
    }

    @Test("Switch on: 409 email-unconfirmed is confirm email")
    func testSwitchOnEmailUnconfirmedIsConfirmEmail() {
        let json = #"{"error":"Conflict","reason":"email-unconfirmed"}"#
        #expect(AuthGate.from(statusCode: 409, body: Self.body(json), accountsSignIn: true) == .confirmEmail)
    }

    @Test("Switch on: 409 tesla-connect is connect Tesla")
    func testSwitchOnTeslaConnectIsConnectTesla() {
        let json = #"{"error":"Conflict","reason":"tesla-connect"}"#
        #expect(AuthGate.from(statusCode: 409, body: Self.body(json), accountsSignIn: true) == .connectTesla)
    }

    @Test("Switch on: 409 tesla-reconnect is reconnect Tesla")
    func testSwitchOnTeslaReconnectIsReconnectTesla() {
        let json = #"{"error":"Conflict","reason":"tesla-reconnect"}"#
        #expect(AuthGate.from(statusCode: 409, body: Self.body(json), accountsSignIn: true) == .reconnectTesla)
    }

    @Test("Switch on: 409 without a reason is reconnect Tesla")
    func testSwitchOnConflictWithoutReasonIsReconnectTesla() {
        #expect(AuthGate.from(statusCode: 409, body: nil, accountsSignIn: true) == .reconnectTesla)
    }

    @Test("Switch on: 409 with an unknown reason keeps the caller's screen")
    func testSwitchOnConflictWithUnknownReasonIsNil() {
        let json = #"{"error":"Conflict","reason":"something-new"}"#
        #expect(AuthGate.from(statusCode: 409, body: Self.body(json), accountsSignIn: true) == nil)
    }

    // MARK: Anything else

    @Test("Unknown status is nil, so the caller keeps its current screen")
    func testUnknownStatusIsNil() {
        #expect(AuthGate.from(statusCode: 500, body: nil, accountsSignIn: false) == nil)
        #expect(AuthGate.from(statusCode: 500, body: nil, accountsSignIn: true) == nil)
    }

    // MARK: AuthStatus, keyed on the accounts header

    @Test("The accounts header on is read case-insensitively and sets accountsSignIn")
    func testAccountsHeaderIsReadCaseInsensitively() {
        let json = #"{"error":"Unauthorized","reason":"signed-out","passkeys":true}"#
        for value in ["on", "ON", "On"] {
            #expect(AuthStatus.from(statusCode: 401, body: Self.body(json), accountsHeader: value) == AuthStatus(
                gate: .signIn(passkeysAvailable: true),
                accountsSignIn: true
            ))
        }
    }

    @Test("A missing or other accounts header means the switch is off")
    func testAccountsHeaderOtherThanOnIsOff() {
        let json = #"{"error":"Unauthorized","reason":"signed-out"}"#
        #expect(AuthStatus.from(statusCode: 401, body: Self.body(json), accountsHeader: nil) == AuthStatus(
            gate: .teslaSignIn,
            accountsSignIn: false
        ))
        #expect(AuthStatus.from(statusCode: 401, body: Self.body(json), accountsHeader: "off") == AuthStatus(
            gate: .teslaSignIn,
            accountsSignIn: false
        ))
    }

    @Test("AuthStatus is nil exactly when the gate is nil")
    func testAuthStatusIsNilForUnknownStatus() {
        #expect(AuthStatus.from(statusCode: 500, body: nil, accountsHeader: "on") == nil)
    }

    @Test("AuthStatus maps a 409 with the accounts header on")
    func testAuthStatusConflictWithAccounts() {
        let json = #"{"error":"Conflict","reason":"email-unconfirmed"}"#
        #expect(AuthStatus.from(statusCode: 409, body: Self.body(json), accountsHeader: "on") == AuthStatus(
            gate: .confirmEmail,
            accountsSignIn: true
        ))
    }
}
