import MapKit
import PWUsageCore
import SwiftUI

/// Keep the original place identity when possible. Never search using a private calendar title.
enum TripMapPlace {
    case stop(EvTransientMapStop)
    case feature(MapFeature)
    case resolved(MKMapItem)

    @MainActor
    func item() async -> MKMapItem {
        let coordinate: CLLocationCoordinate2D
        let request: MKMapItemRequest?
        let label: String?
        switch self {
        case .resolved(let item): return item
        case .stop(let stop):
            label = stop.applePlaceName
            coordinate = .init(latitude: stop.latitude, longitude: stop.longitude)
            request = stop.applePlaceId.flatMap { MKMapItem.Identifier(rawValue: $0) }
                .map { MKMapItemRequest(mapItemIdentifier: $0) }
        case .feature(let feature):
            label = feature.title
            coordinate = feature.coordinate
            request = MKMapItemRequest(feature: feature)
        }
        let item: MKMapItem
        if let request, let resolved = await Self.resolve(request) {
            item = resolved
        } else if #available(iOS 26, *) {
            let location = CLLocation(latitude: coordinate.latitude, longitude: coordinate.longitude)
            item = MKMapItem(location: location, address: nil)
        } else {
            item = MKMapItem(placemark: MKPlacemark(coordinate: coordinate))
        }
        // Maps displays an unnamed coordinate as “Unknown Location”, even at a known address.
        if Self.usableName(item.name) == nil {
            item.name = Self.usableName(label) ?? "Trip destination"
        }
        return item
    }

    // The iOS 26.2 SDK imports the async getter as nonisolated. Keep both MapKit
    // objects on the main actor and use the continuation only to signal completion.
    @MainActor
    private static func resolve(_ request: MKMapItemRequest) async -> MKMapItem? {
        var result: MKMapItem?
        await withCheckedContinuation { continuation in
            request.getMapItem { item, _ in
                result = item
                continuation.resume()
            }
        }
        return result
    }

    private static func usableName(_ name: String?) -> String? {
        guard let name = name?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty,
              name.caseInsensitiveCompare("Unknown Location") != .orderedSame else { return nil }
        return name
    }
}

struct OpenInMapsButton: View {
    let place: TripMapPlace
    @State private var opening = false
    @State private var failed = false

    var body: some View {
        Button { opening = true } label: {
            HStack(spacing: 5) {
                Text("Open in Maps")
                if opening {
                    ProgressView().controlSize(.small)
                } else {
                    Image(systemName: "arrow.up.right").imageScale(.small)
                }
            }
            .frame(minHeight: 44)
        }
        .buttonStyle(.borderless)
        .disabled(opening)
        .accessibilityLabel("Open in Apple Maps")
        .task(id: opening) {
            guard opening else { return }
            defer { opening = false }
            let item = await place.item()
            guard !Task.isCancelled else { return }
            failed = await !item.openInMaps(launchOptions: nil, from: nil)
        }
        .alert("Couldn’t open Apple Maps", isPresented: $failed) { Button("OK", role: .cancel) {} }
    }
}

extension View {
    /// Includes charging stations shown by the system map. Leave trip annotations in charge of trip selection.
    func tripPlaceCallouts() -> some View {
        mapFeatureSelectionDisabled { $0.kind != .pointOfInterest }
            .mapFeatureSelectionContent { feature in
                Annotation("", coordinate: feature.coordinate, anchor: .bottom) {
                    TripPlaceCallout(feature: feature).id(feature)
                }
                .annotationTitles(.hidden)
            }
    }
}

private struct TripPlaceCallout: View {
    let feature: MapFeature
    @State private var item: MKMapItem?

    private var street: String? {
        if #available(iOS 26, *) { return item?.address?.shortAddress }
        guard let place = item?.placemark, let street = place.thoroughfare else { return nil }
        return [place.subThoroughfare, street].compactMap(\.self).joined(separator: " ")
    }

    var body: some View {
        VStack(spacing: 0) {
            if let name = item?.name ?? feature.title {
                Text(name).font(.subheadline.bold()).lineLimit(2)
            }
            if let street, !street.isEmpty {
                Text(street).font(.caption).foregroundStyle(.secondary).lineLimit(2)
            }
            if let item {
                OpenInMapsButton(place: .resolved(item))
            } else {
                ProgressView().frame(minHeight: 44)
            }
        }
        .multilineTextAlignment(.center)
        .padding(.horizontal, 12).padding(.top, 8)
        .frame(maxWidth: 220)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 14))
        .shadow(color: .black.opacity(0.12), radius: 5)
        .task {
            let place = await TripMapPlace.feature(feature).item()
            if !Task.isCancelled { item = place }
        }
    }
}
