import PWUsageCore

/// The choices visible on one screen. Keep plan IDs and window labels distinct, even when
/// the utility supplies the same text for both.
struct RatePlanHistoryQuestion {
    typealias Copy = RatePlanHistoryPresentation

    enum Answer: Hashable {
        case kind(RatePlanKind)
        case plan(String)
        case window(String)
    }

    struct Row: Identifiable {
        let id: Answer
        let title: String
        let detail: String?
        let pill: String?
    }

    let step: RatePlanHistoryFlow.Step
    let title: String
    let rows: [Row]
    let preferred: Answer?
    let helpPlans: [RatePlanHistoryPlanDTO]?
    let caption: String?

    init?(flow: RatePlanHistoryFlow) {
        step = flow.step
        title = Copy.question(flow)
        switch flow.step {
        case .currentKind, .kind:
            let plans = flow.plans(for: flow.step)
            let kinds = Copy.kinds(in: plans)
            let match = flow.preselectedKind.flatMap { kinds.contains($0) ? $0 : nil }
            preferred = (match ?? (kinds.count == 1 ? kinds.first : nil)).map(Answer.kind)
            rows = kinds.map { kind in
                Row(
                    id: .kind(kind), title: Copy.kindTitle(kind),
                    detail: Copy.kindDetail(kind, in: plans),
                    pill: kind == match ? Copy.kindMatchesTeslaPill : nil
                )
            }
            helpPlans = plans
            caption = nil
        case .currentPlan, .plan:
            let plans = flow.plans(for: flow.step)
            let plan = plans.first(where: \.closest) ?? plans.first(where: \.isDefault) ?? plans.first
            preferred = plan.map { .plan($0.id) }
            rows = plans.map {
                Row(
                    id: .plan($0.id), title: Copy.planRowTitle($0, among: plans),
                    detail: Copy.priceRow($0), pill: Copy.planPill($0)
                )
            }
            helpPlans = nil
            caption = nil
        case .peakHours:
            let windows = flow.pickedPlan?.peakWindows ?? []
            let match = windows.first { $0.label == flow.preselectedWindowLabel }
            preferred = (match ?? windows.first).map { .window($0.label) }
            rows = windows.map {
                Row(
                    id: .window($0.label), title: Copy.windowRow($0), detail: nil,
                    pill: $0.label == match?.label ? Copy.hoursMatchTeslaPill : nil
                )
            }
            helpPlans = nil
            caption = Copy.hoursCaption
        case .sinceStart, .switchMonth, .review:
            return nil
        }
    }

    func apply(_ answer: Answer, to flow: inout RatePlanHistoryFlow) {
        guard step == flow.step, rows.contains(where: { $0.id == answer }) else { return }
        switch answer {
        case .kind(let kind):
            guard flow.plans(for: step).contains(where: { $0.kind == kind }) else { return }
            flow.chooseKind(kind)
        case .plan(let id):
            guard let plan = flow.plans(for: step).first(where: { $0.id == id }) else { return }
            flow.choosePlan(plan)
        case .window(let label):
            guard let window = flow.pickedPlan?.peakWindows.first(where: { $0.label == label }) else { return }
            flow.choosePeakWindow(window)
        }
    }
}
