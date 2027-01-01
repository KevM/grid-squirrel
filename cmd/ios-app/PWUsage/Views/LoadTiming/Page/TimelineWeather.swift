import PWUsageCore
import SwiftUI
import WeatherKit

extension EnvironmentValues {
    @Entry var tripWeather: [String: DestinationHour] = [:]
}

struct DestinationWeatherSetting: View {
    @AppStorage private var enabled: Bool

    static func key(_ account: String, _ site: String) -> String {
        "destinationWeather.\(account).\(site)"
    }

    init(account: String, site: String) {
        _enabled = AppStorage(wrappedValue: false, Self.key(account, site))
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
    @State private var service = DestinationWeather()
    @State private var loaded: Request?
    @State private var hours: [String: DestinationHour] = [:]
    @State private var attribution: WeatherAttribution?
    private let request: Request
    private let current: @MainActor () -> Bool

    private struct Request: Equatable {
        let scope: String
        let generation: Int
        let stops: [WeatherStop]
    }

    init(ready: EvTimelineModel.Ready, sections: [TimelineDaySection], folded: Set<String>, stops: EvMapStops?) {
        let ids = Set(sections.filter { !folded.contains($0.id) }.flatMap { $0.day.events.compactMap(\.tripId) })
        let visible = ready.editor.trips.filter { ids.contains($0.id) }
        self.init(ready: ready, visible: visible, stops: stops?.stops ?? [])
    }

    init(ready: EvTimelineModel.Ready, visible: [EvTripForecast], stops: [EvTransientMapStop]) {
        let account = ready.request.account
        let scope = DestinationWeatherSetting.key(account ?? "", ready.request.site)
        _enabled = AppStorage(wrappedValue: false, scope)
        current = ready.editor.isCurrent
        let targets = visible.compactMap { WeatherStop(trip: $0, stops: stops) }
        request = Request(scope: scope, generation: ready.request.generation,
                          stops: account == nil || account == DemoSession.accountScopeID ? [] : targets)
    }

    func body(content: Content) -> some View {
        let active = enabled && current() && !request.stops.isEmpty ? request : nil
        let showing = active != nil && active == loaded && !hours.isEmpty
        content.environment(\.tripWeather, showing ? hours : [:])
            .task(id: active) { await refresh(active) }
        if showing, let attribution {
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

    static func retryAttribution<Value>(
        active: () -> Bool,
        load: @MainActor () async throws -> Value,
        sleep: @MainActor (Duration) async throws -> Void = { try await Task.sleep(for: $0) }
    ) async -> Value? {
        var seconds = 5
        while !Task.isCancelled, active() {
            do {
                let value = try await load()
                return !Task.isCancelled && active() ? value : nil
            } catch is CancellationError {
                return nil
            } catch {
                guard !Task.isCancelled, active() else { return nil }
                do { try await sleep(.seconds(seconds)) } catch { return nil }
                seconds = min(seconds * 2, 300)
            }
        }
        return nil
    }

    private func refresh(_ active: Request?) async {
        if loaded?.scope != active?.scope || loaded?.generation != active?.generation || !enabled {
            service = DestinationWeather()
        }
        loaded = nil
        hours = [:]
        guard let active, current() else { return }
        if attribution == nil {
            guard let value = await Self.retryAttribution(active: { enabled && current() }, load: {
                try await WeatherService.shared.attribution
            }) else { return }
            attribution = value
        }
        while !Task.isCancelled, enabled, current() {
            let result = await service.load(active.stops)
            guard !Task.isCancelled, enabled, current() else { return }
            loaded = active
            hours = result
            let delay = await service.refreshDelay()
            do { try await Task.sleep(for: delay) } catch { return }
            hours = [:]
        }
    }
}
