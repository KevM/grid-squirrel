import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

@MainActor
@Suite("Rate plan actions and destinations")
struct TariffTimelineActionTests {
    typealias Fixtures = TariffTimelineModelTests

    @Test func checkTeslaUsesThePreviousPlanAndRejectsRepeatTaps() async throws {
        let model = TariffTimelineModel()
        let data = try Fixtures.timeline()
        model.accept(data)
        await model.checkTesla {
            #expect(model.isSyncing)
            await model.checkTesla {
                Issue.record("Unexpected second pull")
                return data
            }
            return data
        }
        #expect(!model.isSyncing)
        #expect(model.syncNotice == TeslaDivergenceCopy.syncNotice(
            previousTeslaPlan: data.teslaSync.latestTariffId, refreshed: data
        ))
        await model.checkTesla { throw Fixtures.Failure.offline }
        #expect(!model.isSyncing)
        #expect(model.actionError == "Offline")
        #expect(model.syncNotice == nil)
        #expect(model.timeline == data)
    }

    @Test func retryKeepsTheFailureSeparateFromTimelineRefresh() async throws {
        let model = TariffTimelineModel()
        let data = try Fixtures.timeline()
        await model.retryReattribution {
            #expect(model.isRetryingReattribution)
            throw Fixtures.Failure.offline
        }
        #expect(!model.isRetryingReattribution)
        await model.refresh { data }
        #expect(model.actionError == "Offline")
        await model.retryReattribution {
            await model.retryReattribution {
                Issue.record("Unexpected second retry")
                return data
            }
            return data
        }
        #expect(model.actionError == nil)
        #expect(!model.isRetryingReattribution)
        #expect(model.timeline == data)
    }

    @Test func deleteTargetsOnePeriodAndCanBeRetried() async throws {
        let model = TariffTimelineModel()
        let data = try Fixtures.timeline()
        let period = try #require(data.periods.first)
        model.accept(data)
        await model.delete(period) { id in
            #expect(id == period.periodId)
            await model.delete(period) { _ in
                Issue.record("Unexpected duplicate deletion")
                return data
            }
            throw Fixtures.Failure.offline
        }
        #expect(model.actionError == "Offline")
        #expect(model.timeline == data)
        let updated = try Fixtures.timeline(currency: "CAD")
        await model.delete(period) { _ in updated }
        #expect(model.timeline == updated)
        #expect(model.actionError == nil)
    }

    @Test func automaticAddFormOpensOnceAfterLoading() {
        var route = TariffSheetRoute()
        route.openIfNeeded(startsAddingPlan: true, loaded: false)
        #expect(route.activeModal == nil)
        route.openIfNeeded(startsAddingPlan: true, loaded: true)
        #expect(route.activeModal == .editor(.add))
        route.activeModal = nil
        route.openIfNeeded(startsAddingPlan: true, loaded: true)
        #expect(route.activeModal == nil)
    }

    @Test func unconfirmedSyncPullsOnlyOncePerVisit() async throws {
        let model = TariffTimelineModel()
        let json = TariffTimelineFixture.json.replacingOccurrences(
            of: #""lastSync": null"#,
            with: #""lastSync":{"status":"unconfirmed","at":"2026-02-10T10:00:00Z"}"#
        )
        let data = try MobileContractDecoder.make().decode(SiteTariffsTimelineResponse.self, from: Data(json.utf8))
        var checks = 0
        for _ in 0 ..< 2 {
            await model.open(load: { data }, checkTesla: {
                checks += 1
                throw Fixtures.Failure.offline
            })
        }
        #expect(checks == 1)
        #expect(model.timeline == data)
        #expect(model.actionError == nil)
    }
}
