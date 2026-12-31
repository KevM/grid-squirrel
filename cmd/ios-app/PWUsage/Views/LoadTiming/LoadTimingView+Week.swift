import PWUsageCore
import SwiftUI

extension LoadTimingView {
    @ViewBuilder
    func weekScreen(_ route: WeekMapRoute) -> some View {
        let ready = route.ready
        if ready.editor.isCurrent(), coordinator.accountScopeID == ready.request.account,
           selectedProfile?.id == ready.request.plan.id, isSelected {
            SmartShiftWeekMap(route: route, stops: coordinator.evMapStops) { key in
                weekDestination = key.map { (ready, $0) }
                weekMap = nil
            }
            .task { await coordinator.refreshEvTripsAndMapStopsIfNeeded() }
        } else {
            Color.clear.onAppear { weekMap = nil }
        }
    }

    func finishWeekMap() {
        defer { weekDestination = nil }
        guard let (ready, key) = weekDestination, ready.editor.isCurrent(),
              selectedProfile?.id == ready.request.plan.id, coordinator.accountScopeID == ready.request.account,
              let trip = ready.editor.trips.first(where: { $0.stableKey == key }) else { return }
        if ready.days.contains(where: { $0.events.contains { $0.tripId == trip.id } }) {
            weekReturn = key
        } else {
            openAllTrips(editor: ready.editor)
            ready.editor.tapTrip(key)
        }
    }
}
