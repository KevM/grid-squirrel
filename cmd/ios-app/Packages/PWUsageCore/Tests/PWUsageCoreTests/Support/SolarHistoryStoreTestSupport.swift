import Foundation
import os
import PWUsageCore

actor HistoryAPI: SiteDaysAPI {
    struct Request: Sendable { let from: String; let changedSince: Date? }
    private var responses: [SiteDaysResponse]
    private let failAt: Int?
    private let failure: any Error
    private let onRequest: (@Sendable (Int) -> Void)?
    private(set) var requests: [Request] = []

    init(
        responses: [SiteDaysResponse],
        failAt: Int? = nil,
        failure: any Error = HistoryFailure.injected,
        onRequest: (@Sendable (Int) -> Void)? = nil
    ) {
        self.responses = responses
        self.failAt = failAt
        self.failure = failure
        self.onRequest = onRequest
    }

    func fetchSiteDays(
        siteID: String,
        from: String,
        changedSince: Date?
    ) async throws -> SiteDaysResponse {
        requests.append(Request(from: from, changedSince: changedSince))
        onRequest?(requests.count)
        if requests.count == failAt { throw failure }
        return responses.isEmpty ? SiteDaysResponse(timeZone: .gmt, days: [], nextFrom: nil) : responses.removeFirst()
    }
}

enum HistoryFailure: Error { case injected }

actor SuspendedHistoryAPI: SiteDaysAPI {
    var hasRequest: Bool { requested }
    private var responseContinuation: CheckedContinuation<SiteDaysResponse, Never>?
    private var requestContinuation: CheckedContinuation<Void, Never>?
    private var requested = false

    func fetchSiteDays(
        siteID: String,
        from: String,
        changedSince: Date?
    ) async throws -> SiteDaysResponse {
        requested = true
        requestContinuation?.resume()
        requestContinuation = nil
        return await withCheckedContinuation { responseContinuation = $0 }
    }

    func waitUntilRequested() async {
        guard !requested else { return }
        await withCheckedContinuation { requestContinuation = $0 }
    }

    func resume(with response: SiteDaysResponse) {
        responseContinuation?.resume(returning: response)
        responseContinuation = nil
    }
}

/// Seeds a store the way it was before energy flows: solar-only days in one year file, so `load`,
/// `grid`, `battery` and `soc` are absent. `dayStarts` must all fall in one UTC year.
enum SolarHistoryLegacyFixture {
    static func writeSolarOnlyDays(
        folder: URL,
        scope: SolarForecastSiteScope,
        dayStarts: [Date]
    ) throws {
        let fileManager = FileManager.default
        try fileManager.createDirectory(at: folder, withIntermediateDirectories: true)
        let daysFolder = folder.appendingPathComponent("\(scope.storageHash)-days", isDirectory: true)
        try fileManager.createDirectory(at: daysFolder, withIntermediateDirectories: true)
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        let year = dayStarts.first.map { calendar.component(.year, from: $0) } ?? 2026

        var stateData = Data()
        for _ in 0 ..< (dayStarts.count * 288) {
            var bits = Float(10).bitPattern.littleEndian
            withUnsafeBytes(of: &bits) { stateData.append(contentsOf: $0) }
        }
        let yearPayload: [String: Any] = [
            "year": year,
            "dayStarts": dayStarts.map(\.timeIntervalSinceReferenceDate),
            "counts": Array(repeating: 288, count: dayStarts.count),
            "slots": stateData.base64EncodedString()
        ]
        try JSONSerialization.data(withJSONObject: yearPayload)
            .write(to: daysFolder.appendingPathComponent("\(year).json"))

        let sitePayload: [String: Any] = [
            "timeZone": "UTC",
            "isEnabled": true
        ]
        try JSONSerialization.data(withJSONObject: sitePayload)
            .write(to: folder.appendingPathComponent("\(scope.storageHash).json"))
    }
}

protocol HistoryTestData {}

extension HistoryTestData {
    func response(day fetchedAt: Date, nextFrom: String?) -> SiteDaysResponse {
        let start = ISO8601DateFormatter().date(from: "2026-01-01T00:00:00Z") ?? .distantPast
        let data = SiteDayRecord(
            day: "2026-01-01", dayStart: start, status: .complete, fetchedAt: fetchedAt,
            solarWh: Array(repeating: 1, count: 288).map(Optional.some))
        return SiteDaysResponse(timeZone: zone("UTC"), days: [data], nextFrom: nextFrom)
    }
    func historyDay(day: String, start: Date, fetchedAt: Date, slots: [Double]) -> SiteDayRecord {
        SiteDayRecord(day: day, dayStart: start, status: .complete, fetchedAt: fetchedAt,
                      solarWh: slots.map(Optional.some))
    }
    func historyDayWithSlots(
        day: String,
        start: Date,
        fetchedAt: Date,
        slots: [Double?]
    ) -> SiteDayRecord {
        SiteDayRecord(day: day, dayStart: start, status: .complete, fetchedAt: fetchedAt, solarWh: slots)
    }
    func date(_ value: String) -> Date {
        ISO8601DateFormatter().date(from: value) ?? .distantPast
    }
    /// A first sync reads once from the UTC bootstrap, so it consumes exactly one response.
    func initialResponses(_ response: SiteDaysResponse) -> [SiteDaysResponse] {
        [response]
    }
    func temporaryFolder() -> URL {
        FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    }
    func zone(_ identifier: String) -> TimeZone {
        TimeZone(identifier: identifier) ?? .gmt
    }
}
