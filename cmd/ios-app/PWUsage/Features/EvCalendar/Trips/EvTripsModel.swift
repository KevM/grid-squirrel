/// MapKit routes live for the lifetime of this car’s open editor.
@MainActor
final class EvTripsModel: EvTripEditor {
    let routes = EvTripRoutes()
}
