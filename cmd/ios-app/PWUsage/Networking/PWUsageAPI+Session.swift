import Foundation
import PWUsageCore

extension PWUsageAPI {
    func exchangeSession(_ exchange: MobileSessionExchange) async throws -> MobileSessionCredential {
        let url = try makeURL(path: "/api/mobile/session")
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(exchange)
        // URLSession must not store this response's Set-Cookie on its own: a sign-in
        // cancelled while the request is in flight would otherwise still sign the app in,
        // and could replace the session it already had. The caller stores it instead.
        request.httpShouldHandleCookies = false
        let (body, http) = try await transport.send(request)
        let data = try transport.check(http, data: body)
        guard (try? JSONDecoder().decode(SessionResponse.self, from: data).succeeded) == true else {
            throw PWUsageAPIError.invalidResponse
        }
        let headers = http.allHeaderFields.reduce(into: [String: String]()) { fields, field in
            if let name = field.key as? String, let value = field.value as? String { fields[name] = value }
        }
        let cookies = HTTPCookie.cookies(withResponseHeaderFields: headers, for: url)
            .filter { $0.name == "site_auth" && !$0.value.isEmpty }
        guard !cookies.isEmpty else { throw PWUsageAPIError.invalidResponse }
        return MobileSessionCredential(cookies: cookies)
    }

    func store(_ credential: MobileSessionCredential) {
        for cookie in credential.cookies {
            cookieStorage.setCookie(cookie)
        }
    }

    func logout(credential: MobileSessionCredential?) async throws {
        guard let credential, !credential.cookies.isEmpty else { return }
        let url = try makeURL(path: "/logout")
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        // The local cookie is cleared before this request. Its response's cookie deletion
        // must not reach the jar later, where it could remove a newer sign-in's session.
        request.httpShouldHandleCookies = false
        let headers = HTTPCookie.requestHeaderFields(with: credential.cookies)
        request.setValue(headers["Cookie"], forHTTPHeaderField: "Cookie")
        _ = try await transport.perform(request)
    }

    /// Match a display preference across session rotation. This untrusted claim
    /// never grants access. Only a fresh, authorized hold response can do that.
    var activityAccount: String? {
        struct Subject: Decodable { let sub: String }
        let cookies = (cookieStorage.cookies(for: origin) ?? []).filter { $0.name == "site_auth" }
        guard cookies.count == 1, let cookie = cookies.first else { return nil }
        let parts = cookie.value.split(separator: ".")
        guard parts.count == 3 else { return nil }
        var payload = parts[1].replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        payload += String(repeating: "=", count: (4 - payload.count % 4) % 4)
        guard let data = Data(base64Encoded: payload),
              let subject = try? JSONDecoder().decode(Subject.self, from: data),
              !subject.sub.isEmpty else { return nil }
        return origin.absoluteString + "|" + subject.sub
    }

    func takeSiteAuthCookie() -> MobileSessionCredential? {
        let cookies = (cookieStorage.cookies(for: origin) ?? []).filter { $0.name == "site_auth" }
        for cookie in cookies { cookieStorage.deleteCookie(cookie) }
        return cookies.isEmpty ? nil : MobileSessionCredential(cookies: cookies)
    }

    func clearSiteAuthCookie() {
        guard let cookies = cookieStorage.cookies(for: origin) else { return }
        for cookie in cookies where cookie.name == "site_auth" {
            cookieStorage.deleteCookie(cookie)
        }
    }

    private var cookieStorage: HTTPCookieStorage {
        transport.session.configuration.httpCookieStorage ?? .shared
    }
}

/// The session health check answers `{"ok": bool}`. The property is spelled out
/// and mapped so decoding keeps the server's key.
private struct SessionResponse: Decodable {
    let succeeded: Bool
    private enum CodingKeys: String, CodingKey { case succeeded = "ok" }
}
