import PWUsageCore
import SwiftUI
import WeatherKit

extension EnvironmentValues {
    @Entry var tripWeather: [String: DestinationHour] = [:]
}

struct DestinationWeatherSetting: View {
    @AppStorage private var enabled: Bool

    init(account: String, site: String) {
        _enabled = AppStorage(wrappedValue: false, TripWeatherRequest.key(account, site))
    }

    var body: some View {
        Section {
            Toggle("Show destination weather", isOn: $enabled)
        } footer: {
            Text("This device sends approximate trip destinations to Apple Weather. If your calendar has no "
                + "coordinates, Grid Squirrel uses the U.S. ZIP code or city and state. Apple Weather doesn’t "
                + "receive event names, addresses, times or calendar IDs.")
        }
    }
}

struct TimelineWeather: ViewModifier {
    @AppStorage private var enabled: Bool
    @Environment(\.colorScheme) private var scheme
    @State private var session = TripWeatherSession<WeatherAttribution>(fetch: DestinationWeather.hourly)
    private let request: TripWeatherRequest
    private let current: @MainActor () -> Bool

    init(ready: EvTimelineModel.Ready, sections: [TimelineDaySection], folded: Set<String>, stops: EvMapStops?) {
        let ids = Set(sections.filter { !folded.contains($0.id) }.flatMap { $0.day.events.compactMap(\.tripId) })
        let visible = ready.editor.trips.filter { ids.contains($0.id) }
        self.init(ready: ready, visible: visible, stops: stops?.stops ?? [])
    }

    init(ready: EvTimelineModel.Ready, visible: [EvTripForecast], stops: [EvTransientMapStop]) {
        let account = ready.request.account
        request = TripWeatherRequest(account: account, site: ready.request.site,
                                     generation: ready.request.generation,
                                     isDemo: account == DemoSession.accountScopeID,
                                     trips: visible, stops: stops)
        _enabled = AppStorage(wrappedValue: false, request.scope)
        current = ready.editor.isCurrent
    }

    func body(content: Content) -> some View {
        let active = request.active(enabled: enabled, current: current())
        let hours = session.visibleHours(for: active)
        content.environment(\.tripWeather, hours)
            .task(id: active) {
                await session.refresh(active, current: { enabled && current() }, load: {
                    try await WeatherService.shared.attribution
                })
            }
        if !hours.isEmpty, let attribution = session.attribution {
            Link(destination: attribution.legalPageURL) {
                HStack {
                    let mark = scheme == .dark ? attribution.combinedMarkDarkURL : attribution.combinedMarkLightURL
                    AsyncImage(url: mark) {
                        if let image = $0.image {
                            image.resizable().scaledToFit().frame(height: 15).accessibilityLabel("Apple Weather")
                        } else {
                            Text("Apple Weather")
                        }
                    }
                    Text("Data sources")
                }.font(.caption)
            }
        }
    }
}
