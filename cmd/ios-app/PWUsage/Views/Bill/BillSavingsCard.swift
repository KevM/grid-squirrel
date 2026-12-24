import PWUsageCore
import SwiftUI

/// Card on the Bill tab showing current-cycle savings or a setup prompt that opens Rate Plans.
struct BillSavingsCard: View {
    let state: SavingsState
    let currency: String
    let hasRatePlans: Bool?
    let onOpenRatePlans: () -> Void
    var computedAt: Date?
    var onCaveatAction: (SavingsCaveat.Action) -> Void = { _ in }

    var body: some View {
        if let figures = state.cycle, SavingsPresentation.showsCard(figures) {
            ReadyBillSavingsCard(
                figures: figures,
                currency: currency,
                hasRatePlans: hasRatePlans,
                onOpenRatePlans: onOpenRatePlans,
                onCaveatAction: onCaveatAction,
                computedAt: computedAt
            )
        } else {
            switch state {
            case .notReady(.noReferencePlan):
                setupCard
            case .notReady(.serverPending):
                Text("Calculating Savings for this billing cycle…")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            case .notReady(.repricing):
                Text("Savings are updating after a rate plan change.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            case .notReady(.serverUnavailable):
                Text("Savings are temporarily unavailable.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            default:
                EmptyView()
            }
        }
    }

    private var setupCard: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("See what you’ve saved")
                .font(.subheadline.weight(.semibold))
            Text(SavingsPresentation.billSetupPrompt)
                .font(.caption)
                .foregroundStyle(.secondary)
            Button(SavingsPresentation.ratePlansEntry(hasRatePlans: hasRatePlans).title, action: onOpenRatePlans)
                .emphasisProminentButton()
                .controlSize(.small)
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            SectionTheme.secondaryGroupedBackground,
            in: RoundedRectangle(cornerRadius: 16, style: .continuous)
        )
    }
}

private struct ReadyBillSavingsCard: View {
    let figures: SavingsFigures
    let currency: String
    let hasRatePlans: Bool?
    let onOpenRatePlans: () -> Void
    let onCaveatAction: (SavingsCaveat.Action) -> Void
    var computedAt: Date?

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if figures.daysWithData > 0 {
                DisclosureGroup {
                    VStack(alignment: .leading, spacing: 6) {
                        calculationDetails
                        editButton
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                } label: {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(SavingsPresentation.cycleHeadline(figures, currency: currency))
                            .font(.subheadline.weight(.semibold))
                        Text(SavingsPresentation.billBreakdownLine(figures, currency: currency))
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    .foregroundStyle(Color.primary)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
                    .contentShape(Rectangle())
                }
            } else {
                Text("See what you’ve saved")
                    .font(.subheadline.weight(.semibold))
                calculationDetails
            }
            SavingsCaveatRows(caveats: SavingsPresentation.caveats(figures), onAction: onCaveatAction)
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            SectionTheme.secondaryGroupedBackground,
            in: RoundedRectangle(cornerRadius: 16, style: .continuous)
        )
    }

    @ViewBuilder
    private var calculationDetails: some View {
        if figures.daysWithData < figures.daysInPeriod {
            Text(SavingsPresentation.coverageLine(figures))
                .font(.caption2)
                .foregroundStyle(.tertiary)
        }
        if let share = SavingsPresentation.estimatedShareLine(figures) {
            Text(share)
                .font(.caption2)
                .foregroundStyle(.tertiary)
        }
        if let computedAt { SolarAnalysisFreshnessLabel(computedAt: computedAt) }
    }

    private var editButton: some View {
        Button(SavingsPresentation.ratePlansEntry(hasRatePlans: hasRatePlans).title, action: onOpenRatePlans)
            .font(.caption.weight(.medium))
    }
}

#Preview("Ready") {
    ReadyBillSavingsCard(
        figures: SavingsFigures(
            costs: ScenarioCosts(recorded: 40, batteryFixed: 40, solarAlone: 86, noSolar: 182),
            daysWithData: 18,
            daysInPeriod: 18
        ),
        currency: "USD",
        hasRatePlans: true,
        onOpenRatePlans: {},
        onCaveatAction: { _ in }
    )
    .padding()
}

#Preview("Setup") {
    BillSavingsCard(
        state: .notReady(.noReferencePlan),
        currency: "USD",
        hasRatePlans: false,
        onOpenRatePlans: {}
    )
    .padding()
}
