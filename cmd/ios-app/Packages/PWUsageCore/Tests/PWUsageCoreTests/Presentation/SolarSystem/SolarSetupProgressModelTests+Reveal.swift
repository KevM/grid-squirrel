import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

extension SolarSetupProgressModelTests {
    @Test func acknowledgesRevealOnce() async throws {
        let api = FakeSolarSetupAPI(next: try ServerProgressFixture.fetch())
        let (model, ticker) = make(api)
        try await watch(model, ticker, api: api)
        #expect(model.status?.isRevealOwed == true)

        // Another member used the reveal up while this one plays: it keeps playing here.
        await api.setNext(try ServerProgressFixture.fetch(etag: "\"v2\"") { root in
            ServerProgressFixture.set(&root, "presentation", "revealOwed", false)
        })
        try await tick(ticker)
        #expect(await api.count("fetch") == 2)
        #expect(model.status?.isRevealOwed == true)
        #expect(await api.acknowledgements == 0)

        model.acknowledgeReveal()
        model.acknowledgeReveal()
        #expect(model.status?.isRevealOwed == false)
        try await eventuallyAsync { await api.acknowledgements == 1 }
        try await tick(ticker)
        #expect(await api.acknowledgements == 1)
        #expect(model.status?.isRevealOwed == false)
        model.stop()
    }

    @Test func aFailedRevealAcknowledgementIsRetriedOnTheNextRead() async throws {
        let api = FakeSolarSetupAPI(next: try ServerProgressFixture.fetch())
        let (model, ticker) = make(api)
        try await watch(model, ticker, api: api)
        await api.setFailsAcknowledgement(true)

        model.acknowledgeReveal()
        try await eventuallyAsync { await api.acknowledgements == 1 }
        await api.setFailsAcknowledgement(false)
        try await tick(ticker) // the next read carries the acknowledgement again
        #expect(await api.acknowledgements == 2)
        try await tick(ticker)
        #expect(await api.acknowledgements == 2)
        model.stop()
    }

    @Test func aReadNotWatchedDropsARevealTheServerNoLongerOwes() async throws {
        let api = FakeSolarSetupAPI(next: try ServerProgressFixture.fetch())
        let (model, _) = make(api)
        await model.activate(scope: scope).value
        try #require(model.status?.isRevealOwed == true)
        await api.setNext(try ServerProgressFixture.fetch(etag: "\"v2\"") { root in
            ServerProgressFixture.set(&root, "presentation", "revealOwed", false)
        })
        clock.advance(SolarSetupProgressModel.readMaxAge)
        await model.activate(scope: scope).value
        try #require(model.status?.isRevealOwed == false)
        #expect(await api.acknowledgements == 0)
        model.stop()
    }

    #if DEBUG
        @Test func replayRevealIsLocal() async throws {
            let api = FakeSolarSetupAPI(next: try ServerProgressFixture.fetch { root in
                ServerProgressFixture.set(&root, "presentation", "revealOwed", false)
            })
            let (model, _) = make(api)
            await model.activate(scope: scope).value
            try #require(model.status != nil)
            #expect(model.status?.isRevealOwed == false)
            model.replayReveal()
            #expect(model.status?.isRevealOwed == true)
            model.acknowledgeReveal()
            #expect(model.status?.isRevealOwed == false)
            try await staysTrue { model.status?.isRevealOwed == false }
            #expect(await api.calls == ["fetch"])
            #expect(await api.acknowledgements == 0)
            model.stop()
        }
    #endif
}
