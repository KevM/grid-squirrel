/// MapKit routes live for the lifetime of this car’s open editor.
@MainActor
final class EvTripsModel: EvTripEditor {
    let routes = EvTripRoutes()

    func updateUndo(from before: EvTimelineModel.Ready, to after: EvTimelineModel.Ready) {
        updateUndoImpact { TripCombinationImpact(key: $0, before: before, after: after) }
    }
}
