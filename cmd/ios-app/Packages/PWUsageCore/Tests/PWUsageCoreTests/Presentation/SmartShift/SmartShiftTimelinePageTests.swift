import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

@MainActor
struct SmartShiftTimelinePageTests {
    private typealias Model = SmartShiftTimelineModel<EvTripEditor>
    private let model = Model()
    private let simulation = SmartShiftSimulation<EvTripEditor>()
    private let ready = TimelineExample.busy.ready
    private let previous = SmartShiftAnswer(headline: "Previous plan")
    private let latest = SmartShiftAnswer(headline: "New plan")

    private var scope: Model.TimelineScope {
        let request = ready.request
        return .init(job: request.plan.id, site: request.site, account: request.account,
                     generation: request.generation, location: request.location)
    }

    private func page(_ scope: Model.TimelineScope, selected: Bool = true, authorized: Bool = true,
                      moving: Bool = false, waiting: Bool = false, edit: Bool = false,
                      now: Date? = nil) -> Model.Page {
        let context = Model.PageContext(now: now ?? ready.expiry.addingTimeInterval(-1),
                                        scope: scope, jobs: .loaded, hasJob: true, billUnavailable: false,
                                        canRequest: authorized, isSelected: selected, awaitingLocation: moving,
                                        awaitingForecast: waiting)
        let baseline = Model.TimelineSnapshot(baseline: ready, answer: previous)
        let history = Model.PageHistory(checked: nil, edit: edit ? baseline : nil, previous: baseline)
        return model.resolvePage(context, history: history, request: nil, content: .answer(latest),
                                 simulation: simulation)
    }

    @Test func placeholderNeverStartsRestoration() {
        let result = page(scope)
        #expect(result.route == .page)
        #expect(result.ready == nil)
        #expect(result.timeline?.updatingTrips == true)
        #expect(result.answer == previous)
        #expect(result.expiresPlaceholder)
        #expect(result.settledCheck == nil)
        #expect(!page(scope, waiting: true).expiresPlaceholder)
        #expect(!page(scope, edit: true).expiresPlaceholder)
    }

    @Test func staleTimelineCannotSupplyAnAnswer() {
        var other = scope
        other.account = "another"
        var switched = scope
        switched.site = "elsewhere"
        var renewed = scope
        renewed.generation += 1
        var relocated = scope
        relocated.location += 1
        var car = scope
        car.job = "different"
        for result in [page(other), page(switched), page(renewed), page(relocated), page(car),
                       page(scope, selected: false), page(scope, authorized: false),
                       page(scope, moving: true), page(scope, now: ready.expiry)] {
            #expect(result.timeline == nil)
            #expect(result.answer == latest)
            #expect(!result.expiresPlaceholder)
            #expect(result.settledCheck == result.check)
        }
    }

    @Test func waitingWithoutAuthorizedSnapshotShowsLoading() {
        #expect(page(scope, authorized: false, waiting: true).route == .loading)
        #expect(page(scope, waiting: true).route == .page)
    }

    @Test func disclosureFollowsDisplayedTripOrder() throws {
        let outlook = simulation.outlook(ready)
        let trips = outlook.days.flatMap(\.events).filter { $0.tripId != nil }
        let first = try #require(trips.first)
        let last = try #require(trips.last)
        #expect(outlook.shouldReveal(from: first.key, to: last.key))
        #expect(!outlook.shouldReveal(from: last.key, to: first.key))
        #expect(!outlook.shouldReveal(from: first.key, to: "deleted"))
    }
}
