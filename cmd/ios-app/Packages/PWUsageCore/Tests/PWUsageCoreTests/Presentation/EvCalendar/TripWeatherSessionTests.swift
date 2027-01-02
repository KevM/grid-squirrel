import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

@MainActor
struct TripWeatherSessionTests {
    private let rounded = EvLatLng(latitude: 41, longitude: -87)

    private func request(account: String? = "owner", demo: Bool = false, generation: Int = 1,
                         hasWeatherPoint: Bool = true) -> TripWeatherRequest {
        let trip = EvTripForecast(id: 1, subscriptionId: "calendar", vehicleJobId: "car",
                                  eventUidHash: "id", date: "2026-11-01", startAt: "2026-11-01T06:00:00Z",
                                  endAt: "", displayTitle: "Private", distanceMiles: nil,
                                  estimatedWallKwh: nil, chainedFromPrevious: false, excluded: false)
        let pin = EvTransientMapStop(eventUidHash: "id", vehicleJobId: "car", date: trip.date,
                                     title: "Private", latitude: 42, longitude: -88,
                                     weatherLocation: hasWeatherPoint ? rounded : nil)
        return TripWeatherRequest(account: account, site: "home", generation: generation, isDemo: demo,
                                  trips: [trip], stops: [pin])
    }

    @Test("Only opted-in, current, real accounts with rounded locations can request weather")
    func eligibility() {
        #expect(request(account: nil).active(enabled: true, current: true) == nil)
        #expect(request(demo: true).active(enabled: true, current: true) == nil)
        #expect(request(hasWeatherPoint: false).active(enabled: true, current: true) == nil)
        #expect(request().active(enabled: false, current: true) == nil)
        #expect(request().active(enabled: true, current: false) == nil)
        #expect(request().active(enabled: true, current: true)?.stops.first?.location == rounded)
    }

    @Test("A replacement request cannot lose its hours when the old refresh wakes")
    func replacement() async throws {
        let first = request()
        let second = request(generation: 2)
        let stop = try #require(first.stops.first)
        let session = TripWeatherSession<String> { [rounded] location in
            #expect(location == rounded)
            return [DestinationHour(start: stop.start, symbol: "sun.max", condition: "Clear",
                                    temperature: .init(value: 20, unit: .celsius), chance: 0)]
        }
        await session.refresh(first, current: { true }, sleep: { _ in
            #expect(session.visibleHours(for: second).isEmpty)
            await session.refresh(second, current: { true }, sleep: { _ in throw CancellationError() },
                                  load: { "Apple Weather" })
        }, load: { "Apple Weather" })
        #expect(session.visibleHours(for: first).isEmpty)
        #expect(session.visibleHours(for: second)[stop.key]?.symbol == "sun.max")
        await session.refresh(nil, current: { false }, load: { "Apple Weather" })
        #expect(session.visibleHours(for: second).isEmpty)
    }

    @Test("Opting out during attribution prevents the forecast request")
    func optOut() async {
        let session = TripWeatherSession<String> { _ in
            Issue.record("Weather requested after opt-out")
            return []
        }
        var enabled = true
        await session.refresh(request(), current: { enabled }, load: {
            enabled = false
            return "Apple Weather"
        })
        #expect(session.attribution == nil)
    }
}
