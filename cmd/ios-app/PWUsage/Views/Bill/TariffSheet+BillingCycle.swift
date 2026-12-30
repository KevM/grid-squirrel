import PWUsageCore
import SwiftUI

/// The bill start day and how to save it. Settings passes this to show Rate Plans as the Utility page.
struct UtilityBillingCycle {
    let day: Int
    let save: (Int) async throws -> Void
}

/// The Billing Cycle section of Settings > Utility.
extension TariffSheet {
    var title: String { billingCycle == nil ? "Rate Plans" : "Utility" }

    /// Keeps the bill start day reachable while rate plans load or after they fail to load.
    /// It scrolls, so landscape and large text sizes can't push the day or Try Again off the screen.
    func belowBillingCycle(_ content: some View) -> some View {
        Group {
            if billingCycle != nil {
                ScrollView {
                    billingCycleSection
                        .padding(16)
                        .frame(maxWidth: SectionTheme.maxContentWidth)
                    content
                        .frame(maxWidth: .infinity)
                }
            } else {
                content
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(SectionTheme.groupedBackground)
    }

    @ViewBuilder var billingCycleSection: some View {
        if let billingCycle {
            VStack(alignment: .leading, spacing: 14) {
                sectionHeading("Billing Cycle")
                Button { activeModal = .billingDay } label: {
                    CardContainer(padding: 16, cornerRadius: 16) {
                        HStack {
                            Text(BillingDayPresentation.settingTitle).foregroundStyle(.primary)
                            Spacer(minLength: 8)
                            Text(BillingDayPresentation.rowValue(day: billingCycle.day)).foregroundStyle(.secondary)
                            Image(systemName: "chevron.right")
                                .font(.footnote.weight(.semibold))
                                .foregroundStyle(.tertiary)
                                .accessibilityHidden(true)
                        }
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("settings.billing-day")
                sectionHeading("Rate Plans")
            }
        }
    }

    @ViewBuilder var billingDaySheet: some View {
        if let billingCycle {
            NavigationStack {
                BillingDaySettingsView(day: billingCycle.day, save: billingCycle.save)
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) {
                            Button("Cancel") { activeModal = nil }
                        }
                    }
            }
        }
    }

    private func sectionHeading(_ title: String) -> some View {
        Text(title).font(.headline).accessibilityAddTraits(.isHeader)
    }
}
