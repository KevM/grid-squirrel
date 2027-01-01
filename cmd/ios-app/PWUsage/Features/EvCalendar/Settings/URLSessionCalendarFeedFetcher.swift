import Foundation

/// No cookies, no cache, and the download stops after `maxBytes`. App Transport Security already
/// refuses plain-http redirects.
struct URLSessionCalendarFeedFetcher: CalendarFeedFetching {
    private static let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpShouldSetCookies = false
        configuration.httpCookieAcceptPolicy = .never
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.timeoutIntervalForRequest = 15
        configuration.timeoutIntervalForResource = 15
        return URLSession(configuration: configuration)
    }()

    func prefix(of url: URL, maxBytes: Int) async throws -> Data {
        let (bytes, response) = try await Self.session.bytes(for: URLRequest(url: url))
        guard let http = response as? HTTPURLResponse, (200 ..< 300).contains(http.statusCode) else {
            throw URLError(.badServerResponse)
        }
        var data = Data()
        data.reserveCapacity(maxBytes)
        for try await byte in bytes {
            data.append(byte)
            if data.count >= maxBytes { break }
        }
        bytes.task.cancel()
        return data
    }
}
