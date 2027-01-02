import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

@Suite("Home card decisions")
struct HomeCardPresentationTests {
    private let now = Date(timeIntervalSince1970: 10000)

    @Test("Smart Shift waits for a missing rate plan only if it can fetch one")
    func timelineWait() {
        let loaded = HomeEndpointStatus(hasResponse: true, wait: nil)
        let missing = HomeEndpointStatus(hasResponse: false, wait: nil)
        func phase(canFetch: Bool, hasTimeline: Bool) -> HomeCardPhase {
            HomeLoadingPresentation.smartShiftPhase(
                today: loaded, tariffs: missing, canFetch: canFetch, hasTimeline: hasTimeline, now: now
            )
        }
        #expect(phase(canFetch: false, hasTimeline: false) == .loaded)
        #expect(phase(canFetch: true, hasTimeline: true) == .loaded)
        #expect(phase(canFetch: true, hasTimeline: false) == .waiting(isSlow: false))
    }

    @Test("Only future periods are announced and a missing zone preserves Battery Saver")
    func upcomingRate() {
        let current = DayChartRateBand(start: now, end: now.addingTimeInterval(3600), period: .offPeak)
        let next = DayChartRateBand(start: current.end, end: current.end.addingTimeInterval(3600), period: .onPeak)
        func detail(_ bands: [DayChartRateBand], zone: TimeZone?, hold: String?) -> String? {
            HomeLoadingPresentation.smartShiftDetail(bands: bands, zone: zone, holdTitle: hold, now: now)
        }
        #expect(detail([current], zone: .gmt, hold: nil) == nil)
        #expect(detail([next], zone: nil, hold: "Holding") == "Holding")
        let both = detail([current, next], zone: .gmt, hold: "Holding")
        #expect(both?.hasPrefix(next.period.displayName) == true)
        #expect(both?.hasSuffix("\nHolding") == true)
    }

    @Test("The scoreboard follows verification, connection and loading independently of charge")
    func live() {
        let power = MobileLivePowerResponse(
            siteID: "home", live: .init(solarPower: 1000, loadPower: 500, batteryPower: -500, gridPower: 0),
            stateOfCharge: 65, sources: .init(liveStatusAt: now, stateOfChargeAt: now)
        )
        let live = HomeLiveReadings(power: power, unavailable: false, verified: true, now: now)
        #expect(live.isCurrent)
        #expect(live.charge == 65)
        #expect(live.scoreboard(needsConnection: false, phase: .loaded) != nil)
        #expect(live.scoreboard(needsConnection: true, phase: .loaded) == nil)
        #expect(live.scoreboard(needsConnection: false, phase: .broken) == nil)
        let cached = HomeLiveReadings(power: power, unavailable: false, verified: false, now: now)
        #expect(!cached.isCurrent)
        #expect(cached.scoreboard(needsConnection: false, phase: .loaded) == nil)
    }
}
