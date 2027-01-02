import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

@MainActor
@Suite("Rate plan timeline lifecycle")
struct TariffTimelineModelTests {
    enum Failure: LocalizedError {
        case offline
        var errorDescription: String? { "Offline" }
    }

    static func timeline(currency: String = "USD") throws -> SiteTariffsTimelineResponse {
        let json = TariffTimelineFixture.json.replacingOccurrences(of: "USD", with: currency)
        return try MobileContractDecoder.make().decode(SiteTariffsTimelineResponse.self, from: Data(json.utf8))
    }

    @Test func firstLoadFailureAndRetry() async throws {
        let model = TariffTimelineModel()
        await model.refresh(showSpinner: true) {
            #expect(model.isLoading)
            throw Failure.offline
        }
        #expect(!model.isLoading)
        #expect(model.loadError == "Offline")
        #expect(model.refreshError == nil)
        let data = try Self.timeline()
        await model.refresh(showSpinner: true) { data }
        #expect(model.timeline == data)
        #expect(model.loadError == nil)
    }

    @Test func refreshKeepsVisiblePlansUntilRecovery() async throws {
        let model = TariffTimelineModel()
        let data = try Self.timeline()
        model.accept(data)
        await model.refresh { throw Failure.offline }
        #expect(model.timeline == data)
        #expect(model.loadError == nil)
        #expect(model.refreshError == "Offline")
        await model.refresh { data }
        #expect(model.refreshError == nil)
    }

    @Test(arguments: [true, false])
    func olderReadCannotUndoAnEdit(fails: Bool) async throws {
        let model = TariffTimelineModel()
        let edited = try Self.timeline(currency: "CAD")
        await model.refresh {
            model.accept(edited)
            if fails { throw Failure.offline }
            return try Self.timeline()
        }
        #expect(model.timeline == edited)
        #expect(model.refreshError == nil)
    }

    @Test func cancelledLoadIsSilent() async {
        let model = TariffTimelineModel()
        await model.refresh(showSpinner: true) { throw CancellationError() }
        #expect(model.timeline == nil)
        #expect(model.loadError == nil)
        #expect(!model.isLoading)
    }

    @Test func pollStopsWhenEditorOpensDuringDelay() async throws {
        let model = TariffTimelineModel()
        model.accept(try Self.timeline())
        var paused = false
        await model.poll(
            paused: { paused },
            load: {
                Issue.record("Poll should be paused")
                throw Failure.offline
            },
            sleep: { delay in
                #expect(delay == RatePlansPolling.reattributionInterval)
                paused = true
            }
        )
        #expect(paused)
    }

    @Test func pollingFailureIsSilentAndPreservesData() async throws {
        let model = TariffTimelineModel()
        let data = try Self.timeline()
        model.accept(data)
        var reads = 0
        await model.poll(
            paused: { false },
            load: {
                reads += 1
                throw Failure.offline
            },
            sleep: { _ in }
        )
        #expect(reads == 1)
        #expect(model.timeline == data)
        #expect(model.refreshError == nil)
    }

    @Test func minuteTickAlignsWithNextMinute() async {
        let model = TariffTimelineModel()
        let time = Date(timeIntervalSince1970: 119)
        await model.tickMinutes(
            now: { time },
            sleep: { delay in
                #expect(delay == .seconds(1))
                throw CancellationError()
            }
        )
        #expect(model.minuteTick == time)
    }
}
