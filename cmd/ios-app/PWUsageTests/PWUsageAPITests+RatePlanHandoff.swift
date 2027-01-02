import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

extension PWUsageAPITests {
    @Test("Rate plan exports request the Grid Squirrel schema")
    func requestsGridSquirrelHandoff() async throws {
        StubURLProtocol.requestHandler = { request in
            let url = try #require(request.url)
            let components = try #require(URLComponents(url: url, resolvingAgainstBaseURL: false))
            #expect(components.path == "/api/site/site-1/tariffs/ai-handoff")
            let schema = URLQueryItem(name: "schema", value: "grid-squirrel-rate-plan-handoff/v1")
            #expect(components.queryItems?.contains(schema) == true)
            let body = #"{"markdown":"Prompt","filename":"grid-squirrel-rate-plan-check.md"}"#
            return (try Self.response(request, status: 200), Data(body.utf8))
        }
        _ = try await api.exportRatePlanAiHandoff(siteID: "site-1")
    }
}
