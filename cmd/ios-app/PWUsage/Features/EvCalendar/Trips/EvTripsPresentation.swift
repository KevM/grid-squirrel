import Foundation
import Observation
import PWUsageCore

@MainActor @Observable
final class EvTripsPresentation: Identifiable {
    private let calendar: EvCalendarModel
    private let siteID: String
    private let api: (any EvCalendarAPI)?
    private(set) var model: EvTripsModel

    init(calendar: EvCalendarModel, siteID: String, jobID: String?,
         api: (any EvCalendarAPI)?) {
        self.calendar = calendar
        self.siteID = siteID
        self.api = api
        model = Self.makeModel(calendar: calendar, siteID: siteID, jobID: jobID,
                               api: api, generation: calendar.siteGeneration)
    }

    func resumeIfVerified() {
        guard calendar.canRequestAccountData, calendar.selectedSiteID == siteID,
              !model.distancesInvalidated, !model.isCurrent() else { return }
        model = Self.makeModel(calendar: calendar, siteID: siteID, jobID: model.jobID,
                               api: api, generation: calendar.siteGeneration)
    }

    private static func makeModel(
        calendar: EvCalendarModel, siteID: String, jobID: String?, api: (any EvCalendarAPI)?, generation: Int
    ) -> EvTripsModel {
        EvTripsModel(
            api: api, siteID: siteID, jobID: jobID,
            isCurrent: { [calendar] in
                calendar.isCurrent(siteID: siteID, generation: generation)
            },
            locationChanged: { [calendar, revision = calendar.locationRevision] in
                calendar.awaitingLocationForecast || calendar.locationRevision != revision
            },
            onChanged: { [calendar, revision = calendar.locationRevision] result in
                Task {
                    guard calendar.isCurrent(siteID: siteID, generation: generation) else { return }
                    if let forecast = result.forecast {
                        await calendar.applyMutationForecast(
                            forecast, generation: generation, revision: revision,
                            trips: result.trips, preserveMapStops: true)
                    } else {
                        await calendar.refreshAfterTripEdit()
                    }
                    guard calendar.isCurrent(siteID: siteID, generation: generation) else { return }
                    await calendar.refreshMapStopsIfNeeded(force: false)
                }
            })
    }
}
