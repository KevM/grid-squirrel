import PWUsageCore
import SwiftUI

extension LoadTimingView {
    typealias ChargePlanTask = EvTimelineModel.ChargePlanTask

    func resumeCharges(_ ready: EvTimelineModel.Ready?) async {
        await simulation.open(
            ready, selected: isSelected, scope: coordinator.solarScope, api: evCalendar.api as? any EvPreviewAPI,
            persistence: .init(store: evCalendar.store, now: coordinator.now, onChange: { [weak evCalendar] in
                Task { await evCalendar?.syncReminders() }
            }))
    }
}
