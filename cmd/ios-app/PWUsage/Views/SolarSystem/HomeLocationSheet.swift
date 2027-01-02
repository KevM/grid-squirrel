import MapKit
import PWUsageCore
import SwiftUI

/// One sheet, three ways to set the home location: the current location once ("I'm at home
/// now"), an address or ZIP code search, or a pin on a map. Each is rounded to about 1 km and
/// saved with the home, so everyone with access to it sees the same location.
struct HomeLocationSheet: View {
    @ObservedObject var coordinator: DashboardCoordinator
    let onSaved: (SolarLocationShareResult) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var search = HomeLocationSearchModel(completer: MapKitHomeLocationCompleter())
    @State private var editor: HomeLocationEditor
    @State private var locationTask: Task<Void, Never>?

    init(coordinator: DashboardCoordinator, onSaved: @escaping (SolarLocationShareResult) -> Void) {
        self.coordinator = coordinator
        self.onSaved = onSaved
        _editor = State(initialValue: HomeLocationEditor(coordinator: coordinator))
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    Button {
                        submit()
                    } label: {
                        BusyRowLabel(isBusy: editor.work == .currentLocation) {
                            Label("Use My Current Location", systemImage: "location.fill")
                        }
                    }
                    .disabled(editor.isWorking)
                    if let outcome = editor.outcome { SolarLocationOutcomeView(outcome: outcome) }
                } header: {
                    Text("I’m at home now")
                } footer: {
                    Text("\(Brand.name) reads your location once. You can also search or choose a point on the map.")
                }
                Section {
                    TextField("Address or ZIP code", text: $search.query)
                        .textContentType(.fullStreetAddress)
                        .autocorrectionDisabled()
                        .submitLabel(.search)
                        .disabled(editor.isWorking)
                    ForEach(search.suggestions) { suggestion in
                        Button {
                            locationTask = Task { await editor.choose(suggestion, resolve: search.location) }
                        } label: {
                            BusyRowLabel(isBusy: editor.work == .suggestion(suggestion.id)) {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(suggestion.title).foregroundStyle(.primary)
                                    if !suggestion.subtitle.isEmpty {
                                        Text(suggestion.subtitle).font(.footnote).foregroundStyle(.secondary)
                                    }
                                }
                            }
                        }
                        .buttonStyle(.plain)
                        .disabled(editor.isWorking)
                    }
                } header: {
                    Text("Search")
                }
                Section {
                    Button {
                        editor.mapStart = HomeLocationEditor.MapStart(latitude: nil, longitude: nil)
                    } label: {
                        Label("Choose on Map", systemImage: "map")
                    }
                    .disabled(editor.isWorking)
                } footer: {
                    Text("Searches go to Apple to find matching places. Latitude and longitude are rounded to "
                        + "two decimals (about 1 km) and saved with your home, so everyone with access to it "
                        + "sees the same location. "
                        + "Grid Squirrel sends the rounded location to Open-Meteo for forecasts and weather history."
                        + " If you use EV trip planning, Apple Maps helps plan routes from home.")
                }
            }
            .navigationTitle("Home Location")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") {
                        locationTask?.cancel()
                        dismiss()
                    }
                }
            }
            .navigationDestination(item: $editor.mapStart) { start in
                HomeLocationMapStep(start: start, isSaving: editor.work == .saving) { location in
                    submit(pin: location)
                }
            }
        }
        .interactiveDismissDisabled(editor.isWorking)
        .onChange(of: editor.isCurrent) {
            if !editor.isCurrent {
                locationTask?.cancel()
                dismiss()
            }
        }
    }

    private func submit(pin: SolarHomeLocation? = nil) {
        locationTask = Task {
            if await editor.submit(pin: pin) {
                onSaved(.shared)
                dismiss()
            }
        }
    }
}

/// A fixed center pin over a map the user drags, then confirms.
struct HomeLocationMapStep: View {
    let start: HomeLocationEditor.MapStart
    let isSaving: Bool
    let onConfirm: (SolarHomeLocation) -> Void

    // periphery:ignore - read through its $binding by Map
    @State private var position: MapCameraPosition
    @State private var center: CLLocationCoordinate2D?

    init(
        start: HomeLocationEditor.MapStart,
        isSaving: Bool,
        onConfirm: @escaping (SolarHomeLocation) -> Void
    ) {
        self.start = start
        self.isSaving = isSaving
        self.onConfirm = onConfirm
        if let latitude = start.latitude, let longitude = start.longitude {
            let coordinate = CLLocationCoordinate2D(latitude: latitude, longitude: longitude)
            _position = State(initialValue: .region(MKCoordinateRegion(
                center: coordinate, latitudinalMeters: 3000, longitudinalMeters: 3000)))
            _center = State(initialValue: coordinate)
        } else {
            _position = State(initialValue: .automatic)
        }
    }

    private var searched: CLLocationCoordinate2D? {
        guard let latitude = start.latitude, let longitude = start.longitude else { return nil }
        return CLLocationCoordinate2D(latitude: latitude, longitude: longitude)
    }

    var body: some View {
        Map(position: $position)
            .onMapCameraChange(frequency: .onEnd) { context in center = context.region.center }
            .overlay {
                Image(systemName: "mappin")
                    .font(.largeTitle)
                    .foregroundStyle(.red)
                    .offset(y: -16)
                    .accessibilityHidden(true)
            }
            .safeAreaInset(edge: .bottom) {
                ProminentActionButton(
                    title: "Use This Location", busyTitle: "Saving…", isBusy: isSaving, isEnabled: center != nil
                ) {
                    if let center {
                        onConfirm(HomeLocationSearchModel.pinned(
                            HomeLocationPoint(center), searched: searched.map(HomeLocationPoint.init)))
                    }
                }
                .controlSize(.large)
                .padding()
            }
            .navigationTitle("Move the Map to Your Home")
            .navigationBarTitleDisplayMode(.inline)
            .accessibilityElement(children: .contain)
    }
}
