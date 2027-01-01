import PWUsageCore
import SwiftUI

/// The last step: every span the walk filled in, newest first, behind the greyed Tesla row. Change
/// reopens that answer; Save Rate Plans writes the periods.
struct RatePlanHistoryReviewView: View {
    let review: RatePlanHistoryReview
    let model: RatePlanHistoryModel
    let currency: String
    @State private var changingFixedSpan: RatePlanHistoryReview.Change?

    var body: some View {
        HistoryStepFrame(title: review.title) {
            VStack(spacing: 0) {
                if let teslaRow = review.teslaRow {
                    timelineRow(isLast: review.rows.isEmpty, dot: Color.secondary) { teslaCard(teslaRow) }
                }
                ForEach(review.rows) { row in
                    timelineRow(isLast: row.isLast, dot: Color.emphasis) {
                        spanCard(row)
                    }
                }
            }
            Text(RatePlanHistoryPresentation.reviewFooter)
                .font(.footnote)
                .foregroundStyle(.secondary)
                .padding(.horizontal, 4)
        } footer: {
            if let message = model.errorMessage {
                Text(message)
                    .font(.footnote)
                    .foregroundStyle(.red)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            ProminentActionButton(
                title: RatePlanHistoryPresentation.saveTitle,
                busyTitle: RatePlanHistoryPresentation.savingTitle,
                isBusy: model.isSaving
            ) {
                Task { await model.save() }
            }
            .font(.headline)
            .controlSize(.large)
        }
        .sheet(item: $changingFixedSpan) { target in
            FixedComparisonGuideChange(
                options: target.options,
                range: (target.span.from, target.span.endDate),
                currency: currency,
                utilityName: review.utilityName
            ) { choice in
                model.update { target.apply(choice, to: &$0) }
            }
        }
    }

    private func timelineRow(
        isLast: Bool,
        dot: Color,
        @ViewBuilder card: () -> some View
    ) -> some View {
        HStack(alignment: .top, spacing: 12) {
            VStack(spacing: 4) {
                Circle().fill(dot).frame(width: 12, height: 12).padding(.top, 20)
                Rectangle()
                    .fill(isLast ? Color.clear : Color.secondary.opacity(0.35))
                    .frame(width: 2)
            }
            .frame(width: 14)
            .accessibilityHidden(true)
            card().padding(.bottom, isLast ? 0 : 10)
        }
    }

    private func teslaCard(_ row: RatePlanHistoryPresentation.TeslaRow) -> some View {
        CardContainer(padding: 15, cornerRadius: 16, spacing: 6) {
            Text(row.name).font(.headline)
            Text(row.range).font(.subheadline)
            Text(RatePlanHistoryPresentation.teslaRowCaption).font(.footnote)
        }
        .foregroundStyle(.secondary)
        .accessibilityElement(children: .combine)
    }

    private func spanCard(_ row: RatePlanHistoryReview.Row) -> some View {
        CardContainer(padding: 15, cornerRadius: 16, spacing: 6) {
            VStack(alignment: .leading, spacing: 6) {
                if row.assumed {
                    HistoryPill(text: RatePlanHistoryPresentation.assumedPill, tint: .orange)
                }
                Text(row.title).font(.headline)
                Text(row.range).font(.subheadline)
            }
            .accessibilityElement(children: .combine)
            Button(RatePlanHistoryPresentation.changeTitle) {
                model.update { $0.reopenSpan(at: row.id) }
            }
            .font(.subheadline)
            Divider()
            FixedComparisonRowsView(
                rows: row.comparisons,
                currency: currency,
                onChangeAll: { changingFixedSpan = review.change(for: row.id) }
            )
        }
    }
}
