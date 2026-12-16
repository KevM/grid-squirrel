import Foundation
@testable import PWUsageCore
import Testing

@Suite("WebAuthn JSON for the server's options and responses")
struct WebAuthnJSONTests {
    private static func fixture(_ name: String) throws -> Data {
        let url = try #require(Bundle.module.url(
            forResource: name,
            withExtension: "json",
            subdirectory: "Fixtures/Accounts"
        ))
        return try Data(contentsOf: url)
    }

    @Test("Decodes sign-in options, including base64url challenge and an allow list")
    func testDecodesAssertionOptions() throws {
        let options = try JSONDecoder().decode(
            WebAuthnJSON.AssertionOptions.self,
            from: Self.fixture("webauthn-authentication-options-allow-list")
        )
        #expect(options.rpId == "beta.gridsquirrel.app")
        #expect(options.challenge.count == 32)
        #expect(options.allowCredentialIDs == [Data([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16])])
    }

    @Test("Sign-in options without an allow list decode to no credential IDs")
    func testDecodesDiscoverableAssertionOptions() throws {
        let options = try JSONDecoder().decode(
            WebAuthnJSON.AssertionOptions.self,
            from: Self.fixture("webauthn-authentication-options")
        )
        #expect(options.rpId == "beta.gridsquirrel.app")
        #expect(options.challenge.count == 32)
        #expect(options.allowCredentialIDs.isEmpty)
    }

    @Test("Decodes registration options: relying party, user, challenge and excluded credentials")
    func testDecodesRegistrationOptions() throws {
        let options = try JSONDecoder().decode(
            WebAuthnJSON.RegistrationOptions.self,
            from: Self.fixture("webauthn-registration-options")
        )
        #expect(options.rpId == "beta.gridsquirrel.app")
        #expect(options.userName == "oakridge@example.com")
        #expect(options.userID == Data((0 ..< 16).map(UInt8.init)))
        #expect(options.challenge.count == 32)
        #expect(options.excludeCredentialIDs == [Data([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16])])
    }

    @Test("Base64url fields accept unpadded input")
    func testUnpaddedBase64URLDecodes() throws {
        // "AAECAwQFBgcICQoLDA0ODw" is 16 bytes with the padding stripped.
        let json = #"""
        {"challenge":"AAECAwQFBgcICQoLDA0ODw","rpId":"beta.gridsquirrel.app","allowCredentials":[]}
        """#
        let options = try JSONDecoder().decode(WebAuthnJSON.AssertionOptions.self, from: Data(json.utf8))
        #expect(options.challenge == Data((0 ..< 16).map(UInt8.init)))
    }

    @Test("Assertion response is the base64url AuthenticationResponseJSON with a user handle")
    func testAssertionResponseEncodesWithUserHandle() {
        let data = WebAuthnJSON.assertionResponse(
            credentialID: Data([0xFB, 0xFF]),
            clientDataJSON: Data("{}".utf8),
            authenticatorData: Data([1, 2]),
            signature: Data([3, 4]),
            userHandle: Data([5])
        )
        let expected = #"{"authenticatorAttachment":"platform","clientExtensionResults":{},"id":"-_8","rawId":"-_8","#
            + #""response":{"authenticatorData":"AQI","clientDataJSON":"e30","signature":"AwQ","userHandle":"BQ"},"#
            + #""type":"public-key"}"#
        #expect(data == Data(expected.utf8))
    }

    @Test("Assertion response omits the user handle when there is none")
    func testAssertionResponseOmitsMissingUserHandle() {
        let data = WebAuthnJSON.assertionResponse(
            credentialID: Data([0xFB, 0xFF]),
            clientDataJSON: Data("{}".utf8),
            authenticatorData: Data([1, 2]),
            signature: Data([3, 4]),
            userHandle: nil
        )
        let text = String(data: data, encoding: .utf8) ?? ""
        #expect(!text.contains("userHandle"))
        #expect(!text.contains("="))
    }

    @Test("Registration response is the base64url RegistrationResponseJSON")
    func testRegistrationResponseEncodes() {
        let data = WebAuthnJSON.registrationResponse(
            credentialID: Data([0xFB, 0xFF]),
            clientDataJSON: Data("{}".utf8),
            attestationObject: Data([9, 8])
        )
        let expected = #"{"authenticatorAttachment":"platform","clientExtensionResults":{},"id":"-_8","rawId":"-_8","#
            + #""response":{"attestationObject":"CQg","clientDataJSON":"e30"},"type":"public-key"}"#
        #expect(data == Data(expected.utf8))
    }
}
