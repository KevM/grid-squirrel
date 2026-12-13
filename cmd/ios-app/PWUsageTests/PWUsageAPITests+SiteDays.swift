import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

extension PWUsageAPITests {
    static func fillResponse(
        _ request: URLRequest, status: Int, headers: [String: String] = [:]
    ) throws -> HTTPURLResponse {
        let url = try #require(request.url)
        return try #require(HTTPURLResponse(
            url: url, statusCode: status, httpVersion: nil,
            headerFields: ["Content-Type": "application/json"].merging(headers) { $1 }))
    }

    static let fillDayJSON = """
    {"day":"2026-10-24","dayStart":"2026-10-24T00:00:00.000Z","status":"complete",
     "fetchedAt":"2026-10-27T12:00:00.000Z","solarWh":[5\(String(repeating: ",null", count: 287))],
     "loadWh":[null\(String(repeating: ",null", count: 287))],
     "gridWh":[null\(String(repeating: ",null", count: 287))],
     "batteryWh":[null\(String(repeating: ",null", count: 287))],
     "batterySoc":[null\(String(repeating: ",null", count: 287))]}
    """

    @Test("Site days read requests the site's days endpoint without a siteId query")
    func siteDaysReadUsesDaysEndpoint() async throws {
        var recorded: URLRequest?
        StubURLProtocol.requestHandler = { request in
            recorded = request
            let json = #"{"version":1,"timeZone":"UTC","days":[],"nextFrom":null}"#
            return (try Self.fillResponse(request, status: 200), Data(json.utf8))
        }
        _ = try await api.fetchSiteDays(siteID: "s 1", from: "2026-11-01", changedSince: nil)
        let url = try #require(recorded?.url)
        #expect(url.path == "/api/site/s 1/days")
        #expect(url.absoluteString.contains("/api/site/s%201/days?"))
        let items = try #require(URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems)
        #expect(items == [URLQueryItem(name: "from", value: "2026-11-01")])
    }
}
