import PWUsageCore
import SwiftUI

/// The screen for the flow's current step. Each step keeps its own pending choice, so the view is
/// rebuilt (new `id`) whenever the step changes.
struct RatePlanHistoryStepView: View {
    let flow: RatePlanHistoryFlow
    let model: RatePlanHistoryModel
    let teslaPlanName: String?
    let currency: String

    var body: some View {
        content.id(String(describing: flow.step))
    }

    @ViewBuilder private var content: some View {
        switch flow.step {
        case .currentKind, .kind, .currentPlan, .plan, .peakHours:
            if let question = RatePlanHistoryQuestion(flow: flow) {
                RatePlanChoiceStep(question: question, flow: flow, model: model)
            }
        case .sinceStart:
            RatePlanSinceStartStep(flow: flow, model: model)
        case .switchMonth:
            RatePlanSwitchMonthStep(flow: flow, model: model)
        case .review:
            RatePlanHistoryReviewView(
                review: RatePlanHistoryReview(flow: flow, teslaPlanName: teslaPlanName),
                model: model,
                currency: currency
            )
        }
    }
}

private struct RatePlanChoiceStep: View {
    let question: RatePlanHistoryQuestion
    let flow: RatePlanHistoryFlow
    let model: RatePlanHistoryModel
    @State private var selection: RatePlanHistoryQuestion.Answer?
    @State private var showsHelp = false

    init(question: RatePlanHistoryQuestion, flow: RatePlanHistoryFlow, model: RatePlanHistoryModel) {
        self.question = question
        self.flow = flow
        self.model = model
        _selection = State(initialValue: question.preferred)
    }

    var body: some View {
        HistoryStepFrame(title: question.title) {
            HistoryChoiceCard {
                ForEach(question.rows) { row in
                    if question.helpPlans == nil, row.id != question.rows.first?.id {
                        Divider().padding(.leading, 42)
                    }
                    HistoryChoiceRow(
                        title: row.title, detail: row.detail, pill: row.pill, isSelected: selection == row.id
                    ) { selection = row.id }
                }
            }
            if let caption = question.caption {
                Text(caption)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 4)
            }
            HistoryNotSureButton {
                if question.helpPlans != nil {
                    showsHelp = true
                } else {
                    model.update { $0.stillNotSure() }
                }
            }
        } footer: {
            HistoryContinueButton(isEnabled: selection != nil) {
                guard let selection else { return }
                model.update { question.apply(selection, to: &$0) }
            }
        }
        .sheet(isPresented: $showsHelp) {
            if let plans = question.helpPlans {
                RatePlanKindHelpSheet(
                    utilityName: flow.history.utilityName,
                    plans: plans,
                    hasTeslaPlan: flow.hasTeslaPlan
                ) { model.update { $0.stillNotSure() } }
            }
        }
    }
}

// MARK: - Since the start

private struct RatePlanSinceStartStep: View {
    let flow: RatePlanHistoryFlow
    let model: RatePlanHistoryModel

    var body: some View {
        HistoryStepFrame(title: RatePlanHistoryPresentation.question(flow)) {
            EmptyView()
        } footer: {
            Button { model.update { $0.answerSinceStart(true) } } label: {
                Text(RatePlanHistoryPresentation.yesTitle)
                    .font(.headline)
                    .frame(maxWidth: .infinity)
            }
            .emphasisProminentButton()
            .controlSize(.large)
            Button { model.update { $0.answerSinceStart(false) } } label: {
                Text(RatePlanHistoryPresentation.noTitle)
                    .font(.headline)
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.bordered)
            .tint(.emphasis)
            .controlSize(.large)
            HistoryNotSureButton { model.update { $0.stillNotSure() } }
        }
    }
}

// MARK: - Switch month

private struct RatePlanSwitchMonthStep: View {
    let flow: RatePlanHistoryFlow
    let model: RatePlanHistoryModel
    @State private var month: String

    init(flow: RatePlanHistoryFlow, model: RatePlanHistoryModel) {
        self.flow = flow
        self.model = model
        _month = State(initialValue: flow.defaultSwitchMonth() ?? "")
    }

    var body: some View {
        HistoryStepFrame(title: RatePlanHistoryPresentation.question(flow)) {
            Picker(RatePlanHistoryPresentation.question(flow), selection: $month) {
                ForEach(flow.switchMonths(), id: \.self) { month in
                    Text(RatePlanHistoryPresentation.switchMonthLabel(month)).tag(month)
                }
            }
            .pickerStyle(.wheel)
            .labelsHidden()
            .background(
                SectionTheme.secondaryGroupedBackground,
                in: RoundedRectangle(cornerRadius: 16, style: .continuous)
            )
        } footer: {
            HistoryContinueButton(isEnabled: !month.isEmpty) {
                model.update { $0.chooseSwitchMonth(month) }
            }
        }
    }
}
