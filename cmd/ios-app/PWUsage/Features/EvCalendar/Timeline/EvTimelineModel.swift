// The app editor keeps MapKit routes alive while the timeline is open.
typealias EvTimelineModel = SmartShiftTimelineModel<EvTripsModel>
typealias EvSimulationModel = SmartShiftSimulation<EvTripsModel>

extension EvPlanStore: ChargeChoiceStore {}
