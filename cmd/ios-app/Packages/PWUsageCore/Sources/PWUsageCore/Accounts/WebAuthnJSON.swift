import Foundation

/// WebAuthn JSON for passkeys: the options the server sends (`@simplewebauthn/server` shapes, base64url
/// fields) and the responses the app returns. Foundation only; the platform authorization call stays in
/// the app.
public enum WebAuthnJSON {
    /// Sign-in options. `allowCredentialIDs` is empty for discoverable passkeys.
    public struct AssertionOptions: Decodable, Equatable, Sendable {
        public let challenge: Data
        public let rpId: String
        public let allowCredentialIDs: [Data]

        public init(from decoder: Decoder) throws {
            let wire = try AssertionOptionsWire(from: decoder)
            challenge = try Base64URL.decode(wire.challenge)
            rpId = wire.rpId
            allowCredentialIDs = try (wire.allowCredentials ?? []).map { try Base64URL.decode($0.id) }
        }
    }

    /// Registration options, with the server's nested `rp` and `user` flattened.
    public struct RegistrationOptions: Decodable, Equatable, Sendable {
        public let challenge: Data
        public let rpId: String
        public let userID: Data
        public let userName: String
        public let excludeCredentialIDs: [Data]

        public init(from decoder: Decoder) throws {
            let wire = try RegistrationOptionsWire(from: decoder)
            challenge = try Base64URL.decode(wire.challenge)
            rpId = wire.relyingParty.id
            userID = try Base64URL.decode(wire.user.id)
            userName = wire.user.name
            excludeCredentialIDs = try (wire.excludeCredentials ?? []).map { try Base64URL.decode($0.id) }
        }
    }

    /// The `AuthenticationResponseJSON` the server verifies, with base64url fields.
    public static func assertionResponse(
        credentialID: Data,
        clientDataJSON: Data,
        authenticatorData: Data,
        signature: Data,
        userHandle: Data?
    ) -> Data {
        let response = AssertionResponseWire(
            authenticatorData: Base64URL.encode(authenticatorData),
            clientDataJSON: Base64URL.encode(clientDataJSON),
            signature: Base64URL.encode(signature),
            userHandle: userHandle.map(Base64URL.encode)
        )
        return encode(CredentialResponseWire(credentialID: credentialID, response: response))
    }

    /// The `RegistrationResponseJSON` the server verifies, with base64url fields.
    public static func registrationResponse(credentialID: Data, clientDataJSON: Data, attestationObject: Data) -> Data {
        let response = RegistrationResponseWire(
            attestationObject: Base64URL.encode(attestationObject),
            clientDataJSON: Base64URL.encode(clientDataJSON)
        )
        return encode(CredentialResponseWire(credentialID: credentialID, response: response))
    }

    private static func encode<Value: Encodable>(_ value: Value) -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        // Encoding plain strings and optionals cannot fail.
        return (try? encoder.encode(value)) ?? Data()
    }
}

// MARK: - Wire shapes (file-private; the public types above are what the app uses)

private struct AssertionOptionsWire: Decodable {
    let challenge: String
    let rpId: String
    let allowCredentials: [CredentialIDWire]?
}

private struct RegistrationOptionsWire: Decodable {
    let challenge: String
    let relyingParty: RelyingPartyWire
    let user: UserWire
    let excludeCredentials: [CredentialIDWire]?

    enum CodingKeys: String, CodingKey {
        case challenge
        case relyingParty = "rp"
        case user
        case excludeCredentials
    }
}

private struct RelyingPartyWire: Decodable {
    let id: String
}

private struct UserWire: Decodable {
    let id: String
    let name: String
}

private struct CredentialIDWire: Codable {
    let id: String
}

private struct CredentialResponseWire<Response: Encodable>: Encodable {
    let id: String
    let rawId: String
    let type = "public-key"
    let authenticatorAttachment = "platform"
    let clientExtensionResults = EmptyExtensionsWire()
    let response: Response

    init(credentialID: Data, response: Response) {
        id = Base64URL.encode(credentialID)
        rawId = id
        self.response = response
    }
}

private struct EmptyExtensionsWire: Encodable {}

private struct AssertionResponseWire: Encodable {
    let authenticatorData: String
    let clientDataJSON: String
    let signature: String
    let userHandle: String?
}

private struct RegistrationResponseWire: Encodable {
    let attestationObject: String
    let clientDataJSON: String
}

/// Unpadded base64url, the encoding WebAuthn uses on the wire.
enum Base64URL {
    static func encode(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    /// Accepts padded or unpadded input.
    static func decode(_ string: String) throws -> Data {
        var standard = string
            .replacingOccurrences(of: "-", with: "+")
            .replacingOccurrences(of: "_", with: "/")
        let remainder = standard.count % 4
        if remainder > 0 {
            standard += String(repeating: "=", count: 4 - remainder)
        }
        guard let data = Data(base64Encoded: standard) else {
            throw DecodingError.dataCorrupted(.init(codingPath: [], debugDescription: "Invalid base64url"))
        }
        return data
    }
}
