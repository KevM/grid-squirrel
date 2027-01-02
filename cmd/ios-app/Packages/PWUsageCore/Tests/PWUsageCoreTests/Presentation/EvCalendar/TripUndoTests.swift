import Foundation
@testable import PWUsagePresentation
import Testing

extension EvTripsModelTests {
    @Test func onlyTheLatestTripChangeCanExpire() async throws {
        let model = await make([EvPlanFixtures.trip("a", id: 1), EvPlanFixtures.trip("b", id: 2, hour: 17)])
        let start = ContinuousClock.now
        model.toggleCombined(model.trips[1])
        await model.waitUntilIdle()
        let first = try #require(model.undoDeadline)
        #expect(first >= start.advanced(by: .seconds(8)))
        #expect(model.undoMessage == "Trips combined")
        model.toggleCombined(model.trips[1])
        await model.waitUntilIdle()
        model.expireUndo(at: first)
        #expect(model.undoMessage == "Trips separated")
        model.expireUndo(at: try #require(model.undoDeadline))
        #expect(model.undoMessage == nil)
        model.undoChange()
        #expect(!model.isWriting)
    }
}
