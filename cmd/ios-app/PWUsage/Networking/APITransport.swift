import Foundation
import os
import PWUsageCore

/// Authenticated API traffic only. Presigned file downloads use their own cookieless session.
final class APITransport: Sendable {
    let session: URLSession
    private let appVersion: String?
    private let updateRequiredHandler: OSAllocatedUnfairLock<(@Sendable (AppUpdateRequirement) -> Void)?>

    init(
        session: URLSession, appVersion: String?,
        onUpdateRequired: (@Sendable (AppUpdateRequirement) -> Void)?
    ) {
        self.session = session
        self.appVersion = appVersion
        updateRequiredHandler = OSAllocatedUnfairLock(initialState: onUpdateRequired)
    }

    func setUpdateRequiredHandler(_ handler: (@Sendable (AppUpdateRequirement) -> Void)?) {
        updateRequiredHandler.withLock { $0 = handler }
    }

    func get(_ url: URL) async throws -> Data {
        try await perform(URLRequest(url: url))
    }

    func perform(_ request: URLRequest) async throws -> Data {
        let (data, http) = try await send(request)
        return try check(http, data: data)
    }

    /// Endpoints with their own status semantics inspect the reply before calling check.
    /// The minimum-version gate applies even to those endpoints.
    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        var outgoing = request
        if let appVersion, !appVersion.isEmpty {
            outgoing.setValue(appVersion, forHTTPHeaderField: SharedWebSession.appVersionHeaderField)
        }
        let (data, response): (Data, URLResponse)
        do {
            (data, response) = try await session.data(for: outgoing)
        } catch let error as URLError where error.code == .cancelled {
            // The task asking was cancelled (a screen went away or reloaded): callers skip a
            // CancellationError, whereas URLError.cancelled would show as "cancelled".
            throw CancellationError()
        }
        guard let http = response as? HTTPURLResponse else { throw PWUsageAPIError.invalidResponse }
        if http.statusCode == 426 { throw handleUpdateRequired(data: data) }
        return (data, http)
    }

    func check(_ http: HTTPURLResponse, data: Data) throws -> Data {
        guard (200 ..< 300).contains(http.statusCode) else {
            if http.statusCode == 401 { throw PWUsageAPIError.signInRequired }
            if http.statusCode == 426 { throw handleUpdateRequired(data: data) }
            if (500 ..< 600).contains(http.statusCode) {
                throw PWUsageAPIError.recoverableServerError(statusCode: http.statusCode)
            }
            let failure = try? JSONDecoder().decode(ErrorResponse.self, from: data)
            let message = failure?.code == "TESLA_CONNECTION_REQUIRED" ? failure?.code : failure?.error
            throw PWUsageAPIError.requestRejected(statusCode: http.statusCode, message: message)
        }
        return data
    }

    private func handleUpdateRequired(data: Data) -> PWUsageAPIError {
        let requirement = (try? JSONDecoder().decode(AppUpdateRequirement.self, from: data)) ?? .fallback
        let handler = updateRequiredHandler.withLock { $0 }
        handler?(requirement)
        return .updateRequired(requirement)
    }

    struct ErrorResponse: Decodable {
        let error: String?
        let code: String?
    }
}
