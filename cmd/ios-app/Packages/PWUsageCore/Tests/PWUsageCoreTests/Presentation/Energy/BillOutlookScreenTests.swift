import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

@MainActor
struct BillOutlookScreenTests {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)
    private var end: Date { now.addingTimeInterval(86400) }

    private func point(_ amount: Double) -> BillOutlookPoint {
        .init(date: end, buckets: [], complete: true, estimatedCost: amount, periods: [])
    }

    private func screen(
        waiting: Bool = false, unavailable: Bool = false, zone: String? = "UTC",
        complete: Bool = true, recorded: Bool = true, cost: Double? = 10, projected: Double? = 40,
        evaluate: @escaping () -> Void = {}
    ) -> BillOutlookScreen {
        let history = BillOutlookHistory(points: recorded ? [point(10)] : [], observedThrough: now,
                                         complete: complete, tariffTimeline: [])
        let cache = BillOutlookProjectionCache { _, _, _, _, _ in
            evaluate()
            return .init(points: projected.map { [point($0)] } ?? [], usesSolar: true, usesHistory: false)
        }
        return BillOutlookScreen(
            history: history, context: zone.map { .init(timeZone: $0, slots: [], asOf: now) },
            forecast: [], now: now, cycleEnd: end, soFar: cost, timeZone: "UTC",
            unavailable: unavailable, waiting: waiting, cache: cache)
    }

    @Test("An eligible estimate supplies the chart, progress and source together")
    func ready() {
        var calls = 0
        let view = screen { calls += 1 }
        #expect(calls == 1)
        #expect(view.projection == .amount(40, label: "By cycle end"))
        #expect(view.fillFraction == 0.25)
        #expect(view.result.points == [point(40)])
        #expect(view.basis == BillOutlookPresentation.projectionBasis(usesSolar: true, usesHistory: false))
        #expect(view.daysLeft == "1 day left")
        #expect(!view.showsForecastUnavailable)
    }

    @Test("Waiting reserves an empty bar without warning or evaluating")
    func waiting() {
        let view = screen(waiting: true) { Issue.record("Unexpected evaluation") }
        #expect(view.projection == .pending)
        #expect(view.fillFraction == 0)
        #expect(view.basis == nil)
        #expect(!view.showsForecastUnavailable)
    }

    @Test("An unavailable bill stops waiting and keeps recorded data")
    func unavailable() {
        let view = screen(waiting: true, unavailable: true) { Issue.record("Unexpected evaluation") }
        #expect(view.projection == .none)
        #expect(view.fillFraction == nil)
        #expect(view.chartHistory != nil)
        #expect(view.showsForecastUnavailable)
    }

    @Test("Missing or mismatched planning contexts cannot price this site", arguments: [nil, "Europe/Paris"])
    func invalidContext(zone: String?) {
        let view = screen(zone: zone) { Issue.record("Unexpected evaluation") }
        #expect(view.projection == .none)
        #expect(view.savingsMove == nil)
    }

    @Test("Only a complete recorded chart gets the unavailable message")
    func fallback() {
        #expect(screen(projected: nil).showsForecastUnavailable)
        #expect(!screen(complete: false, projected: nil).showsForecastUnavailable)
        let empty = screen(recorded: false, projected: nil)
        #expect(empty.chartHistory == nil)
        #expect(!empty.showsForecastUnavailable)
    }

    @Test("Missing, negative or declining balances hide progress", arguments: [nil, -1.0, 50.0])
    func noBar(cost: Double?) {
        #expect(screen(cost: cost).fillFraction == nil)
    }
}
