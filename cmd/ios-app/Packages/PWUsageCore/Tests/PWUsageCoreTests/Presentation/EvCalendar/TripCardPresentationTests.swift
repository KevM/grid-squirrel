import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

struct TripCardPresentationTests {
    @Test func swipeLeavesScrollingAlone() {
        #expect(TripCardPresentation.isSwipe(.init(width: -75, height: 9)))
        #expect(!TripCardPresentation.isSwipe(.init(width: -40, height: 70)))
        #expect(!TripCardPresentation.isSwipe(.init(width: 20, height: 5)))
    }

    @Test func leaveByUsesOnlyTheCurrentDriveAndRoundsEarlier() {
        let start = Date(timeIntervalSince1970: 3600)
        func leave(_ seconds: Double, linked: Bool, travel: Double? = nil) -> TimeInterval? {
            TripCardPresentation.leaveBy(start: start, departure: start.addingTimeInterval(-seconds),
                                         chained: linked, travelTime: travel)?.timeIntervalSince1970
        }
        #expect(leave(600, linked: false) == 2700)
        #expect(leave(601, linked: false) == 2640)
        #expect(leave(0, linked: false) == nil)
        #expect(leave(7200, linked: false) == -3900)
        #expect(leave(7200, linked: true) == nil)
        #expect(leave(7200, linked: true, travel: 900) == 2400)
    }

    @Test func nearbyStopsSpreadOutFromTheirAddresses() {
        let anchors = [CGPoint(x: 110, y: 100), CGPoint(x: 125, y: 90)]
        let size = CGSize(width: 260, height: 190)
        let layout = StopPinLayout(anchors: anchors, widths: [32, 32], size: size)
        #expect(layout.centers[0].x < anchors[0].x)
        #expect(layout.centers[1].x > anchors[1].x)
        #expect(layout.centers[1].x - layout.centers[0].x > 36)
        let far = [CGPoint(x: 60, y: 90), CGPoint(x: 190, y: 90)]
        #expect(StopPinLayout(anchors: far, widths: [32, 32], size: size).centers == far)
    }
}
