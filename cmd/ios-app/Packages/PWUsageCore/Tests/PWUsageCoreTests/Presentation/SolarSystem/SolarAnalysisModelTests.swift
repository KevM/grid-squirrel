import Foundation
import Observation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

@MainActor
final class SolarAnalysisModelTests {
    let home = SolarForecastSiteScope(accountScopeID: "account", siteID: "first")
    let directory = URL.temporaryDirectory.appendingPathComponent(UUID().uuidString)

    private let defaults: UserDefaults

    init() throws {
        defaults = try #require(UserDefaults(suiteName: directory.lastPathComponent))
    }

    deinit {
        try? FileManager.default.removeItem(at: directory)
        UserDefaults.standard.removePersistentDomain(forName: directory.lastPathComponent)
    }

    private func model(_ api: SolarAnalysisStub) -> SolarAnalysisModel {
        let model = SolarAnalysisModel(api: api, store: SolarAnalysisStore(directory: directory),
                                       defaults: defaults)
        model.authorizedScope = { [home] in home }
        model.restore(scope: home)
        return model
    }

    @Test func concurrentReadersShareTheFetchWhenOneLeaves() async throws {
        let api = SolarAnalysisStub()
        let subject = model(api)
        api.holdRequests = true
        let first = Task { await subject.refresh() }
        try await eventually { api.pending != nil }
        let second = Task { await subject.refresh() }
        first.cancel()
        try await staysTrue { api.analysisRequests == ["first"] }
        api.completeRequest()
        await first.value
        await second.value
        #expect(api.analysisRequests == ["first"])
        #expect(subject.snapshot != nil)
    }

    @Test func pendingResultPreservesLastSuccessfulSnapshot() async throws {
        let api = SolarAnalysisStub()
        let subject = model(api)
        await subject.refresh()
        let snapshot = try #require(subject.snapshot)
        api.returnsPending = true
        await subject.refresh()
        #expect(subject.snapshot == snapshot)
        #expect(api.analysisRequests.count == 2)
    }

    @Test func accessDeniedDiscardsThePreviouslyCachedSnapshot() async {
        let api = SolarAnalysisStub()
        let subject = model(api)
        await subject.refresh()
        api.denied = true
        await subject.refresh()
        #expect(subject.state == .failed)
        #expect(model(api).snapshot == nil)
    }

    @Test func markingFindingsSeenNotifiesObservers() async {
        let api = SolarAnalysisStub()
        api.includesHealth = true
        let subject = model(api)
        await subject.refresh()
        #expect(subject.snapshot?.solarHealth?.report != nil)
        await confirmation("Settings observes the unread indicator") { changed in
            _ = withObservationTracking {
                subject.hasUnreadFinding
            } onChange: {
                changed()
            }
            subject.markFindingsSeen()
        }
    }

    @Test func aMissingAuthorizationCannotFetchOrPublish() async {
        let api = SolarAnalysisStub()
        let subject = model(api)
        subject.authorizedScope = { nil }
        await subject.refresh()
        #expect(api.analysisRequests.isEmpty)
        #expect(subject.state == .pending)
    }

    @Test func invalidCacheDoesNotPreventRefresh() async throws {
        let api = SolarAnalysisStub()
        let subject = model(api)
        await subject.refresh()
        let file = directory.appendingPathComponent(home.storageHash).appendingPathExtension("json")
        try Data("invalid".utf8).write(to: file)
        let restored = model(api)
        #expect(restored.state == .pending)
        await restored.refresh()
        #expect(restored.snapshot != nil)
        #expect(model(api).snapshot == restored.snapshot)
    }
}
