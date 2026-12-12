import Foundation
import PWUsageCore

/// Counts the full-history calls and answers from queued replies (the last one repeats).
final class FakeFullHistoryAPI: FullHistoryAPI, @unchecked Sendable {
    enum Reply { case value(HistoryAccess?), failure }
    struct Failure: Error {}

    private let lock = NSLock()
    private var activity: [Reply]
    private var optIn: [Reply]
    private var read: [Reply]
    private var _activityCalls: [String] = []
    private var _optInCalls: [String] = []
    private var _readCalls: [String] = []

    init(activity: [Reply] = [], optIn: [Reply] = [], read: [Reply] = []) {
        self.activity = activity
        self.optIn = optIn
        self.read = read
    }

    static let sampleAccess = HistoryAccess(
        state: .available, activeDays: 20, daysNeeded: 14, availableOn: nil, blockedBy: nil,
        historyStart: "2023-03-03", loadedBack: nil, progress: nil, completedAt: nil)

    var activityCalls: [String] { lock.withLock { _activityCalls } }
    var optInCalls: [String] { lock.withLock { _optInCalls } }
    var readCalls: [String] { lock.withLock { _readCalls } }

    func recordSiteActivity(siteID: String) async throws -> HistoryAccess? {
        try lock.withLock {
            _activityCalls.append(siteID)
            return try Self.next(&activity)
        }
    }

    func optInFullHistory(siteID: String) async throws -> HistoryAccess? {
        try lock.withLock {
            _optInCalls.append(siteID)
            return try Self.next(&optIn)
        }
    }

    func historyAccess(siteID: String) async throws -> HistoryAccess? {
        try lock.withLock {
            _readCalls.append(siteID)
            return try Self.next(&read)
        }
    }

    private static func next(_ replies: inout [Reply]) throws -> HistoryAccess? {
        let reply = replies.count > 1 ? replies.removeFirst() : (replies.first ?? .failure)
        switch reply {
        case .value(let access): return access
        case .failure: throw Failure()
        }
    }
}
