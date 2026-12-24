import Foundation
import PWUsageCore

extension ISO8601DateFormatter {
    /// The server's `toISOString()` timestamps carry milliseconds.
    nonisolated(unsafe) static let accountsFractional: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter
    }()
}

extension PWUsageAPI: AccountsAPI {
    func authStatus() async throws -> AuthStatus? {
        let (data, http) = try await send(URLRequest(url: makeURL(path: "/api/auth/status")))
        let header = http.value(forHTTPHeaderField: "X-Accounts-Sign-In")
        return AuthStatus.from(statusCode: http.statusCode, body: data, accountsHeader: header)
    }

    func startEmailSignIn(email: String) async throws -> String {
        try await challengeID(path: "/api/auth/email/start", email: email)
    }

    func verifyEmailSignIn(challengeID: String, code: String) async throws -> Bool {
        let answer = ChallengeAnswer(challengeId: challengeID, code: code)
        let data = try await accountsPost("/api/auth/email/verify", answer)
        // A missing flag offers nothing: a second passkey for the same account is worse than no offer.
        return (try? JSONDecoder().decode(EmailSignInResponse.self, from: data))?.offerPasskey ?? false
    }

    func startEmailConfirmation(email: String) async throws -> String {
        try await challengeID(path: "/api/account/email", email: email)
    }

    func verifyEmailConfirmation(challengeID: String, code: String) async throws {
        _ = try await accountsPost("/api/account/email/verify", ChallengeAnswer(challengeId: challengeID, code: code))
    }

    func passkeySignInOptions() async throws -> Data {
        try await accountsPost("/api/auth/passkey/options", body: nil)
    }

    func verifyPasskeySignIn(_ response: Data) async throws {
        _ = try await accountsPost("/api/auth/passkey/verify", body: response)
    }

    func passkeyCount() async throws -> Int? {
        struct Summary: Decodable { let id: String }
        struct Listing: Decodable { let passkeys: [Summary] }
        let request = URLRequest(url: try makeURL(path: "/api/account/passkeys"),
                                 cachePolicy: .reloadIgnoringLocalCacheData)
        let (data, http) = try await send(request)
        if http.statusCode == 404 { return nil }
        guard http.statusCode == 200 else { throw Self.accountsError(http.statusCode, data: data) }
        return try JSONDecoder().decode(Listing.self, from: data).passkeys.count
    }

    func passkeyRegistrationOptions() async throws -> Data {
        try await accountsPost("/api/account/passkeys/registration-options", body: nil)
    }

    func registerPasskey(_ response: Data) async throws {
        _ = try await accountsPost("/api/account/passkeys/registration", body: response)
    }

    func connectTicket() async throws -> String {
        let data = try await accountsPost("/api/mobile/connect-ticket", body: nil)
        guard let ticket = try? JSONDecoder().decode(TicketResponse.self, from: data).ticket, !ticket.isEmpty else {
            throw PWUsageAPIError.invalidResponse
        }
        return ticket
    }

    private func challengeID(path: String, email: String) async throws -> String {
        let data = try await accountsPost(path, EmailRequest(email: email))
        guard let id = try? JSONDecoder().decode(ChallengeResponse.self, from: data).challengeId, !id.isEmpty else {
            throw PWUsageAPIError.invalidResponse
        }
        return id
    }

    private func accountsPost(_ path: String, _ body: some Encodable) async throws -> Data {
        try await accountsPost(path, body: JSONEncoder().encode(body))
    }

    /// Posts JSON and maps a failure from the server's own `error` string. No `Origin` header is
    /// added: the server's cross-origin check lets a native request through.
    private func accountsPost(_ path: String, body: Data?) async throws -> Data {
        var request = URLRequest(url: try makeURL(path: path))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = body ?? Data("{}".utf8)
        let (data, http) = try await send(request)
        guard (200 ..< 300).contains(http.statusCode) else { throw Self.accountsError(http.statusCode, data: data) }
        return data
    }

    static func accountsError(_ statusCode: Int, data: Data) -> AccountsAPIError {
        let failure = try? JSONDecoder().decode(AccountsFailure.self, from: data)
        switch failure?.error {
        case "email_in_use", "tesla_email_of_other_account": return .emailInUse
        case "invalid_email": return .invalidEmail
        case "invalid", "bad_secret", "wrong_code": return .wrongCode
        case "expired", "used": return .expired
        case "too_many_attempts": return .tooManyAttempts
        case "temporarily_unavailable": return .unavailable
        case "retry_later":
            let date = failure?.retryAfter.flatMap { ISO8601DateFormatter.accountsFractional.date(from: $0) }
            return .retryLater(date ?? Date(timeIntervalSinceNow: 30))
        default: return .rejected(statusCode: statusCode)
        }
    }
}

private struct EmailRequest: Encodable { let email: String }
private struct ChallengeAnswer: Encodable { let challengeId: String; let code: String }
private struct ChallengeResponse: Decodable { let challengeId: String }
private struct EmailSignInResponse: Decodable { let offerPasskey: Bool? }
private struct TicketResponse: Decodable { let ticket: String }
private struct AccountsFailure: Decodable { let error: String?; let retryAfter: String? }
