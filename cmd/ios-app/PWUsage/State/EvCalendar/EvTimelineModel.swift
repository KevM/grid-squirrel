import Foundation
import Observation
import PWUsageCore

@MainActor @Observable
final class EvTimelineModel {
    struct Request: Equatable {
        let site: String
        let account: String?
        let generation: Int
        let location: Int
        let forecast: String
        let zone: String
        let plan: EvVehicleChargePlan
        let trips: [EvSavedTrip]
    }

    struct Ready {
        let request: Request
        let wire: EvTimeline
        let days: [EvTimeline.OutlookDay]
        let editor: EvTripsModel
        let expiry: Date
        let joined: [EvTripForecast]
        var updatingTrips = false
        var unavailable: @MainActor () -> Void = {}
    }

    private var ready: Ready?
    private var unavailableRequest: Request?

    // SwiftUI renders once before the request task starts.
    func isPending(_ request: Request?, now: Date) -> Bool {
        guard let request else { return false }
        if let ready, ready.request == request { return ready.expiry <= now }
        return unavailableRequest != request
    }

    @ObservationIgnored private var token = 0
    @ObservationIgnored private var refreshed = false

    func current(_ request: Request?, now: Date) -> Ready? {
        guard let ready, ready.request == request, ready.expiry > now,
              ready.editor.isCurrent(), ready.editor.isWriting || ready.editor.trips == ready.joined else { return nil }
        return ready
    }

    /// Only the view can reuse the old structure while an edit is being priced.
    /// Saved charges and new edits must still use a validated baseline.
    func editingSnapshot(_ request: Request?, now: Date, checking: Bool) -> Ready? {
        guard let request, var ready, ready.expiry > now, retainedEditor(for: request) != nil,
              ready.request.zone == request.zone else { return nil }
        let editor = ready.editor
        let changed = editor.trips != ready.joined
        let validatingEdit = checking && editor.editedForecast == request.forecast
        guard editor.isWriting || changed || validatingEdit else { return nil }
        ready.updatingTrips = true
        return ready
    }

    func retainedEditor(for request: Request) -> EvTripsModel? {
        guard let ready, ready.editor.isCurrent(), ready.request.account == request.account,
              ready.request.generation == request.generation, ready.request.site == request.site,
              ready.request.location == request.location, ready.request.plan.id == request.plan.id else { return nil }
        return ready.editor
    }

    func isLoaded(_ request: Request) -> Bool { ready?.request == request }

    func retry(_ request: Request) {
        refreshed = false
        if unavailableRequest == request { unavailableRequest = nil }
    }

    func reset() {
        refreshed = false
        token += 1
        ready = nil
        unavailableRequest = nil
    }

    private func prepareTrips(_ editor: EvTripsModel, request: Request, wire: EvTimeline) async -> Bool {
        // Only reuse the trips that came with this exact mutation forecast.
        if editor.editedForecast == request.forecast,
           wire.matches(request.plan, trips: editor.trips, forecastAt: request.forecast) {
            return true
        }
        return await editor.reloadTrips()
    }

    private func install(_ next: Ready, now: Date) {
        if let ready, ready.expiry > now, retainedEditor(for: next.request) === next.editor {
            next.editor.updateUndo(from: ready, to: next)
        }
        ready = next
    }

    func load(_ request: Request, api: any EvTimelineAPI, editor: EvTripsModel,
              now: () -> Date, refresh: () async -> Void) async -> Date? {
        token += 1
        let generation = token
        func current() -> Bool { !Task.isCancelled && token == generation && editor.isCurrent() }
        unavailableRequest = nil
        guard current() else { return nil }
        // An invalid or expired reply must also retire a previous answer for this request.
        var installed = false
        defer {
            if !installed, current() {
                ready = nil
                unavailableRequest = request
            }
        }
        do {
            let wire = try await api.fetchTimeline(siteID: request.site, jobID: request.plan.id)
            guard current(), let expiry = EvTimeline.instant(wire.validUntil), expiry > now(),
                  let issued = EvTimeline.instant(wire.asOf), issued < expiry,
                  issued <= now().addingTimeInterval(30), wire.timeZone == request.zone,
                  let days = wire.outlook else { return nil }
            await editor.waitUntilIdle()
            guard current() else { return nil }
            guard await prepareTrips(editor, request: request, wire: wire) else { return nil }
            guard current(), !editor.isWriting, expiry > now() else { return nil }
            guard wire.matches(request.plan, trips: editor.trips, forecastAt: request.forecast) else {
                ready = nil
                if !refreshed {
                    refreshed = true
                    await refresh()
                }
                return nil
            }
            refreshed = false
            let next = Ready(request: request, wire: wire, days: days, editor: editor,
                             expiry: expiry, joined: editor.trips, unavailable: { [weak self] in
                                 guard let self, token == generation else { return }
                                 reset()
                                 unavailableRequest = request
                             })
            install(next, now: now())
            installed = true
            return expiry
        } catch {
            return nil
        }
    }
}
