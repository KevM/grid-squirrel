import Foundation
import PWUsageCore

/// Frame only the selected outing, including detours from routes that have finished loading.
/// A new request key permits an intentional refit even when the person has panned the map.
struct WeekMapFit: Equatable {
    let key: String
    let region: EvMapRegion?
    let wide: Bool
    let size: CGSize

    init(week: SmartShiftWeek, itinerary: WeekItinerary, day: String?, selected: String?,
         refits: Int, wide: Bool, viewport: CGSize, inset: CGFloat, corners: (EvRouteLeg) -> [EvLatLng]) {
        key = "\(day ?? "week")/\(selected ?? "all")/\(refits)"
        self.wide = wide
        size = CGSize(width: viewport.width - (wide ? inset : 0), height: viewport.height - (wide ? 0 : inset))
        var places = week.stops.filter { selected == nil || itinerary.focusedKeys.contains($0.id) }
            .map { EvLatLng(latitude: $0.latitude, longitude: $0.longitude) }
        for drive in itinerary.drives where drive.highlighted {
            if let leg = drive.leg { places += corners(leg) }
        }
        region = places.isEmpty ? nil : EvMapFit.region(home: week.home, stops: places)
    }
}
