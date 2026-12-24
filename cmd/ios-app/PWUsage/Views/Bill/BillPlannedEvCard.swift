import PWUsageCore
import SwiftUI

/// Separate Bill Outlook callout for upcoming EV charging (per-charge totals only,
/// never added on top of the historical baseline bill projection).
struct BillPlannedEvCard: View {
    let summary: EvCalendarBillSummary

    var body: some View {
        DisclosureGroup {
            Text("Next 10 days. Your bill estimate already accounts for your usual charging.")
                .font(.caption)
                .foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
        } label: {
            VStack(alignment: .leading, spacing: 4) {
                ViewThatFits(in: .horizontal) {
                    HStack {
                        title
                        Spacer(minLength: 8)
                        cost
                    }
                    VStack(alignment: .leading, spacing: 4) {
                        title
                            .labelStyle(.titleOnly)
                        cost
                    }
                }
                .font(.subheadline.weight(.semibold))
                Text("\(summary.totalPlannedWallKwh.formatted(.number.precision(.fractionLength(0)))) kWh")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .monospacedDigit()
            }
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .foregroundStyle(Color.primary)
            .multilineTextAlignment(.leading)
            .fixedSize(horizontal: false, vertical: true)
            .contentShape(Rectangle())
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(SectionTheme.secondaryGroupedBackground, in: RoundedRectangle(cornerRadius: 16))
    }

    private var title: some View {
        Label("Planned EV Charging", systemImage: "ev.charger")
    }

    private var cost: some View {
        Text(DashboardPresentation.currency(summary.totalEstimatedCost, code: summary.currencyCode))
            .monospacedDigit()
    }
}
