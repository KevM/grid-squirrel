import PWUsageCore

/// A visible row keeps its index in the original history. Empty ranges can be hidden,
/// so a position in the rendered list is not a valid edit target.
struct RatePlanHistoryReview {
    struct Row: Identifiable {
        let id: Int
        let assumed: Bool
        let title: String
        let range: String
        let comparisons: [FixedComparisonRow]
        let isLast: Bool
    }

    struct Change: Identifiable {
        let id: Int
        let span: RatePlanHistoryFlow.Span
        let options: [FixedComparisonOption]

        func apply(_ choice: FixedComparisonChoice, to flow: inout RatePlanHistoryFlow) {
            guard flow.step == .review, flow.spans.indices.contains(id), flow.spans[id] == span else { return }
            flow.chooseFixed(choice, forSpanAt: id)
        }
    }

    let title: String
    let teslaRow: RatePlanHistoryPresentation.TeslaRow?
    let rows: [Row]
    private let flow: RatePlanHistoryFlow

    init(flow: RatePlanHistoryFlow, teslaPlanName: String?) {
        self.flow = flow
        title = RatePlanHistoryPresentation.question(flow)
        teslaRow = RatePlanHistoryPresentation.teslaRow(history: flow.history, teslaPlanName: teslaPlanName)
        let visible = flow.reviewSpans
        rows = visible.map { index, span in
            Row(
                id: index, assumed: span.assumed,
                title: RatePlanHistoryPresentation.spanTitle(span),
                range: RatePlanHistoryPresentation.spanRange(span),
                comparisons: flow.comparisonRows(forSpanAt: index),
                isLast: index == visible.last?.index
            )
        }
    }

    var utilityName: String { flow.history.utilityName }

    func change(for id: Int) -> Change? {
        guard rows.contains(where: { $0.id == id }) else { return nil }
        return Change(id: id, span: flow.spans[id], options: flow.fixedOptions(forSpanAt: id))
    }
}
