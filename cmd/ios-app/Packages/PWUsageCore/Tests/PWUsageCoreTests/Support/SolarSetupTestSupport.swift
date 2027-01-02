import Foundation
import PWUsageCore
import Testing

/// Shared by the server solar setup tests: a scriptable `SolarSetupAPI` and small recorders.
actor FakeSolarSetupAPI: SolarSetupAPI {
    var next: SolarSystemFetch
    /// What the write routes answer, when it differs from what a fetch answers.
    var writeNext: SolarSystemFetch?
    /// While set, a fetch parks after recording its call until `releaseFetch()`.
    var holdsFetch = false
    /// While set, a fetch that carries the reveal acknowledgement fails like an unreachable server.
    var failsAcknowledgement = false
    /// While set, every fetch fails like an unreachable server.
    var failsFetch = false
    private(set) var fetchIsParked = false
    private var parked: CheckedContinuation<Void, Never>?
    private(set) var calls: [String] = []
    /// Fetches sent with `ackReveal=1`; each is also a "fetch" in `calls`.
    private(set) var acknowledgements = 0
    /// What each nudge answers, in order; `.accepted` once these run out.
    var nudgeAnswers: [SolarSetupNudge] = []
    private(set) var lastEtag: String?
    private(set) var lastLocation: SolarHomeLocation?

    init(next: SolarSystemFetch) { self.next = next }

    func fetchSolarSystem(siteID: String, etag: String?, acknowledgingReveal: Bool) async throws -> SolarSystemFetch {
        calls.append("fetch")
        if acknowledgingReveal {
            acknowledgements += 1
            if failsAcknowledgement { throw PWUsageAPIError.invalidResponse }
        }
        if failsFetch { throw URLError(.notConnectedToInternet) }
        lastEtag = etag
        let answer = next
        if holdsFetch {
            fetchIsParked = true
            await withCheckedContinuation { parked = $0 }
            fetchIsParked = false
        }
        return answer
    }

    private var locationError: (any Error)?
    func failLocationSave(_ error: any Error) { locationError = error }
    private var holdLocation = false
    private var locationWaiter: CheckedContinuation<Void, Never>?

    func pauseLocationSave() { holdLocation = true }
    func resumeLocationSave() {
        holdLocation = false
        locationWaiter?.resume()
        locationWaiter = nil
    }

    func saveLocation(_ location: SolarHomeLocation, siteID: String) async throws -> SolarSystemFetch {
        calls.append("saveLocation")
        lastLocation = location
        if holdLocation { await withCheckedContinuation { locationWaiter = $0 } }
        if let locationError { throw locationError }
        return writeNext ?? next
    }

    func saveManualLayout(_ layout: ServerManualLayout, siteID: String) async throws -> SolarSystemFetch {
        calls.append("saveManualLayout"); return next
    }

    func clearManualLayout(siteID: String) async throws -> SolarSystemFetch {
        calls.append("clearManualLayout"); return next
    }

    func nudgeOnboarding(siteID: String) async throws -> SolarSetupNudge {
        calls.append("nudge")
        return nudgeAnswers.isEmpty ? .accepted : nudgeAnswers.removeFirst()
    }

    func setNudgeAnswers(_ answers: [SolarSetupNudge]) { nudgeAnswers = answers }
    func count(_ call: String) -> Int { calls.count { $0 == call } }
    func restartOnboarding(siteID: String) async throws -> SolarSystemFetch {
        calls.append("restart"); return next
    }

    func setFailsAcknowledgement(_ fails: Bool) { failsAcknowledgement = fails }
    func setFailsFetch(_ fails: Bool) { failsFetch = fails }
    func setNext(_ fetch: SolarSystemFetch) { next = fetch }
    func setWriteNext(_ fetch: SolarSystemFetch?) { writeNext = fetch }
    func holdFetch() { holdsFetch = true }

    func releaseFetch() {
        holdsFetch = false
        parked?.resume()
        parked = nil
    }
}

final class SolarTestClock: @unchecked Sendable {
    private let lock = NSLock()
    private var value: Date
    init(_ value: Date) { self.value = value }
    var now: Date { lock.withLock { value } }
    func advance(_ seconds: TimeInterval) { lock.withLock { value = value.addingTimeInterval(seconds) } }
}

final class SolarChangeLog: @unchecked Sendable {
    private let lock = NSLock()
    private var scopes: [SolarForecastSiteScope] = []
    func add(_ scope: SolarForecastSiteScope) { lock.withLock { scopes.append(scope) } }
    var all: [SolarForecastSiteScope] { lock.withLock { scopes } }
}

final class SolarFixtureAnchor {}

/// Server bodies for coordinator tests, cut from the shared `server-solar-system.json` fixture.
enum SolarSetupFixture {
    /// The fixture with its location moved and, unless `withLayout`, no detected result or manual
    /// layout; `manual: false` drops only the manual layout.
    static func fetch(
        latitude: Double? = nil, longitude: Double? = nil, withLayout: Bool = true, manual: Bool = true
    ) throws
        -> SolarSystemFetch {
        var root = try fixtureRoot()
        var layout = try #require(root["solarLayout"] as? [String: Any])
        if let latitude, let longitude {
            layout["latitude"] = latitude
            layout["longitude"] = longitude
            layout["resultLatitude"] = latitude
            layout["resultLongitude"] = longitude
        }
        if !withLayout {
            for key in ["result", "status", "detectedAt", "attemptedAt", "manualLayout", "manualSetAt"] {
                layout[key] = NSNull()
            }
        }
        if !manual { layout["manualLayout"] = NSNull() }
        root["solarLayout"] = layout
        let data = try JSONSerialization.data(withJSONObject: root)
        let system = try MobileContractDecoder.make().decode(ServerSolarSystem.self, from: data)
        return .body(system, data: data, etag: "\"v1\"")
    }

    static func fixtureRoot() throws -> [String: Any] {
        try #require(JSONSerialization.jsonObject(with: fixtureData()) as? [String: Any])
    }

    static func fixtureData() throws -> Data {
        #if SWIFT_PACKAGE
            let url = Bundle.module.url(
                forResource: "server-solar-system", withExtension: "json", subdirectory: "Fixtures")
        #else
            let url = Bundle(for: SolarFixtureAnchor.self).url(
                forResource: "server-solar-system", withExtension: "json")
        #endif
        return try Data(contentsOf: #require(url))
    }
}

/// Server bodies cut from the shared `server-solar-system.json` fixture, for the progress tests.
enum ServerProgressFixture {
    /// The fixture with `edit` applied to its JSON object.
    static func data(_ edit: (inout [String: Any]) -> Void = { _ in }) throws -> Data {
        var root = try SolarSetupFixture.fixtureRoot()
        edit(&root)
        return try JSONSerialization.data(withJSONObject: root)
    }

    static func system(_ edit: (inout [String: Any]) -> Void = { _ in }) throws -> ServerSolarSystem {
        try MobileContractDecoder.make().decode(ServerSolarSystem.self, from: data(edit))
    }

    static func fetch(etag: String = "\"v1\"", _ edit: (inout [String: Any]) -> Void = { _ in }) throws
        -> SolarSystemFetch {
        let data = try data(edit)
        let system = try MobileContractDecoder.make().decode(ServerSolarSystem.self, from: data)
        return .body(system, data: data, etag: etag)
    }

    static func timestamp(_ date: Date) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.string(from: date)
    }

    /// Sets one key in `root[section]`.
    static func set(_ root: inout [String: Any], _ section: String, _ key: String, _ value: Any) {
        var object = root[section] as? [String: Any] ?? [:]
        object[key] = value
        root[section] = object
    }

    /// No detected result and no manual layout, so nothing is found yet.
    static func dropLayout(_ root: inout [String: Any]) {
        for key in ["result", "manualLayout"] { set(&root, "solarLayout", key, NSNull()) }
        set(&root, "presentation", "revealOwed", false)
    }
}
