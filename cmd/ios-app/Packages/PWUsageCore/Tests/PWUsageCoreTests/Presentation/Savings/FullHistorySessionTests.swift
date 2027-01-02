import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

@MainActor
@Suite("Full History response ordering")
struct FullHistorySessionTests {
    private let scope = SolarForecastSiteScope(accountScopeID: "owner", siteID: "home")

    @Test("A delayed activity refresh cannot undo the owner's opt-in", arguments: [true, false])
    func refreshDuringOptIn(fails: Bool) async throws {
        let api = DelayedHistoryAPI()
        let model = FullHistoryModel(api: api)
        await model.activate(scope: scope)
        api.pauseActivity = true
        defer { api.resumeActivity(fails: true)
            model.end() }
        let refresh = Task { await model.refresh() }
        try await eventually { api.waiting }
        await model.optIn()
        #expect(model.access?.state == .loading)
        api.resumeActivity(fails: fails)
        await refresh.value
        #expect(model.access?.state == .loading)
        #expect(model.lastFailure == nil)
    }

    @Test("An older refresh cannot replace a newer status")
    func overlappingRefresh() async throws {
        let api = DelayedHistoryAPI()
        let model = FullHistoryModel(api: api)
        await model.activate(scope: scope)
        api.pauseActivity = true
        defer { api.resumeActivity(fails: true) }
        let refresh = Task { await model.refresh() }
        try await eventually { api.waiting }
        api.state = .covered
        await model.refresh()
        api.resumeActivity(fails: false)
        await refresh.value
        #expect(model.access?.state == .covered)
    }

    @Test("A reply from a previous selection cannot set the next session's failure")
    func sessionChanged() async throws {
        let api = DelayedHistoryAPI()
        let model = FullHistoryModel(api: api)
        api.pauseActivity = true
        defer { api.resumeActivity(fails: true) }
        let first = Task { await model.activate(scope: scope) }
        try await eventually { api.waiting }
        model.end()
        await model.activate(scope: scope)
        api.resumeActivity(fails: true)
        await first.value
        #expect(model.lastFailure == nil)
        #expect(model.access?.state == .available)
    }
}

@MainActor
private final class DelayedHistoryAPI: FullHistoryAPI {
    var state = HistoryAccess.State.available
    var pauseActivity = false
    private var gate: CheckedContinuation<Void, any Error>?
    var waiting: Bool { gate != nil }

    func recordSiteActivity(siteID _: String) async throws -> HistoryAccess? {
        let answer = access(state)
        if pauseActivity {
            pauseActivity = false
            try await withCheckedThrowingContinuation { gate = $0 }
        }
        return answer
    }

    func resumeActivity(fails: Bool) {
        let pending = gate
        gate = nil
        if fails { pending?.resume(throwing: URLError(.timedOut)) } else { pending?.resume() }
    }

    func optInFullHistory(siteID _: String) async throws -> HistoryAccess? { access(.loading) }
    func historyAccess(siteID _: String) async throws -> HistoryAccess? { access(.covered) }

    private func access(_ state: HistoryAccess.State) -> HistoryAccess {
        HistoryAccess(state: state, activeDays: 20, daysNeeded: 14, availableOn: nil, blockedBy: nil,
                      historyStart: "2023-03-03", loadedBack: nil, progress: nil, completedAt: nil)
    }
}
