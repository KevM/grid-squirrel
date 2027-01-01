import Foundation
import os
@testable import PWUsage
import PWUsageCore
import Testing

extension PWUsageAPITests {
    @Test("Unchecked requests still enforce the app version gate once before endpoint mapping")
    func transportUpdateGate() async throws {
        let calls = OSAllocatedUnfairLock(initialState: 0)
        let transport = APITransport(session: session, appVersion: "2.0+7") { _ in
            calls.withLock { $0 += 1 }
        }
        StubURLProtocol.requestHandler = { request in
            #expect(request.value(forHTTPHeaderField: SharedWebSession.appVersionHeaderField) == "2.0+7")
            let url = try #require(request.url)
            let http = try #require(HTTPURLResponse(url: url, statusCode: 426, httpVersion: nil, headerFields: nil))
            return (http, Data())
        }
        await #expect(throws: PWUsageAPIError.updateRequired(.fallback)) {
            _ = try await transport.send(URLRequest(url: api.origin))
        }
        #expect(calls.withLock { $0 } == 1)
    }

    @Test("Only site discovery treats a forbidden response as an expired sign-in")
    func forbiddenIsEndpointSpecific() async throws {
        StubURLProtocol.requestHandler = { request in
            let url = try #require(request.url)
            let http = try #require(HTTPURLResponse(url: url, statusCode: 403, httpVersion: nil, headerFields: nil))
            return (http, Data(#"{"error":"denied"}"#.utf8))
        }
        await #expect(throws: PWUsageAPIError.signInRequired) { try await api.fetchSites() }
        await #expect(throws: PWUsageAPIError.requestRejected(statusCode: 403, message: "denied")) {
            try await api.fetchLivePower(siteID: "home")
        }
    }

    @Test("Raw status handling preserves a conditional reply while normal requests reject it")
    func rawConditionalStatus() async throws {
        StubURLProtocol.requestHandler = { request in
            let url = try #require(request.url)
            let http = try #require(HTTPURLResponse(url: url, statusCode: 304, httpVersion: nil, headerFields: nil))
            return (http, Data())
        }
        let (_, http) = try await api.transport.send(URLRequest(url: api.origin))
        #expect(http.statusCode == 304)
        await #expect(throws: PWUsageAPIError.requestRejected(statusCode: 304, message: nil)) {
            try await api.transport.get(api.origin)
        }
    }
}
