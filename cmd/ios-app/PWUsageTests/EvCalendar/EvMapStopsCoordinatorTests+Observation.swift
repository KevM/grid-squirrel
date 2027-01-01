import Observation
@testable import PWUsage
import Testing

extension EvMapStopsCoordinatorTests {
    @Test("Reading pins through the dashboard observes both arrival and removal")
    func observesPins() async {
        let (coordinator, _) = await makeReady()
        await confirmation("Pins arrived") { changed in
            _ = withObservationTracking { coordinator.evCalendar.mapStops } onChange: { changed() }
            await coordinator.evCalendar.refreshMapStopsIfNeeded(force: false)
        }
        await confirmation("Pins cleared") { changed in
            _ = withObservationTracking { coordinator.evCalendar.mapStops } onChange: { changed() }
            coordinator.authenticationInvalidated()
        }
    }
}
