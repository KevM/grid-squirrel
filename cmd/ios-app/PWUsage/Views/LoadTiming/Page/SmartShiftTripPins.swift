import MapKit
import PWUsageCore
import SwiftUI

/// The pins of a trips map: home and the stops, with the picked trip drawn on top. Shared by the page's map and
/// the full-screen map, so a trip looks the same in both.
@MainActor
enum SmartShiftTripPins {
    static func colors(
        calendars: [EvCalendarSubscription], trips: [(key: String, calendarID: String?)]
    ) -> [String: Color] {
        var result: [String: Color] = [:]
        for trip in trips {
            if let calendar = calendars.first(where: { $0.id == trip.calendarID }) {
                result[trip.key] = EvCalendarColor(calendar).tint
            }
        }
        return result
    }

    @MapContentBuilder
    static func content(
        stops: [EvTransientMapStop], home: EvLatLng?, focus: Set<String>?, pick: String?,
        colors: [String: Color]
    ) -> some MapContent {
        let layers = TripPinLayers(stops: stops, home: home, focus: focus, pick: pick)
        ForEach(layers.dots) { stop in
            Annotation(stop.title, coordinate: coordinate(stop.latitude, stop.longitude)) {
                OtherTripDot(color: colors[stop.id] ?? .gray)
            }
            .annotationTitles(.hidden)
        }
        if let home, layers.showsHome {
            Marker("Home", systemImage: "house.fill", coordinate: coordinate(home.latitude, home.longitude))
                .tint(.gray)
        }
        ForEach(layers.pins) { stop in
            Marker(stop.title, systemImage: "car.fill", coordinate: coordinate(stop.latitude, stop.longitude))
                .tint(colors[stop.id] ?? Color.emphasis)
        }
        if let stop = layers.picked {
            Annotation(stop.title, coordinate: coordinate(stop.latitude, stop.longitude), anchor: .bottom) {
                SelectedTripPin(calendarColor: colors[stop.id])
            }
            .annotationTitles(.visible)
        }
    }

    static func coordinate(_ latitude: Double, _ longitude: Double) -> CLLocationCoordinate2D {
        CLLocationCoordinate2D(latitude: latitude, longitude: longitude)
    }
}

/// The picked trip's pin: the calendar color with a white ring, a little larger than the others.
struct SelectedTripPin: View {
    let calendarColor: Color?

    var fill: Color { calendarColor ?? .emphasis }
    var glyph: Color { calendarColor == nil ? .onEmphasis : .black }

    var body: some View {
        Image(systemName: "car.fill")
            // A fixed size: the circle doesn't grow with text, so the glyph mustn't either.
            .font(.system(size: 17, weight: .semibold))
            .foregroundStyle(glyph)
            .frame(width: 36, height: 36)
            .background(fill, in: Circle())
            .overlay(Circle().stroke(.white, lineWidth: 2))
            .shadow(radius: 2)
    }
}

/// A trip outside the day or trip in focus: still on the map, but quiet.
private struct OtherTripDot: View {
    let color: Color

    var body: some View {
        Circle()
            .fill(color)
            .frame(width: 10, height: 10)
            .overlay(Circle().stroke(.white, lineWidth: 1.5))
            .shadow(radius: 1)
    }
}
