import PWUsageCore
import SwiftUI

/// Separate Bill Outlook callout for upcoming EV charging (per-charge totals only,
/// never added on top of the historical baseline bill projection).
struct BillPlannedEvCard: View {
    let summary: EvCalendarBillSummary
    var vehicles: [EvVehicleChargePlan] = []
    var onOpenSmartShift: ((String) -> Void)?

    var plannedVehicles: [EvVehicleChargePlan] {
        vehicles.filter { !$0.sessions.isEmpty }
    }

    var body: some View {
        DisclosureGroup {
            VStack(alignment: .leading, spacing: 6) {
                Text("Next 10 days. Your bill estimate already accounts for your usual charging.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                smartShiftLink
                    .font(.caption.weight(.medium))
            }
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

    @ViewBuilder
    private var smartShiftLink: some View {
        let plans = plannedVehicles
        if let onOpenSmartShift, let first = plans.first {
            if plans.count == 1 {
                Button("View in Smart Shift") { onOpenSmartShift(first.vehicleJobId) }
            } else {
                Menu("View in Smart Shift") {
                    ForEach(plans) { plan in
                        Button(plan.vehicleName) { onOpenSmartShift(plan.vehicleJobId) }
                    }
                }
            }
        }
    }

    private var title: some View {
        Label("Planned EV Charging", systemImage: "ev.charger")
    }

    private var cost: some View {
        Text(DashboardPresentation.currency(summary.totalEstimatedCost, code: summary.currencyCode))
            .monospacedDigit()
    }
}
