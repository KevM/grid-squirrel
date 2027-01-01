import PWUsageCore
import SwiftUI

/// Sheet that edits the site's solar and Powerwall costs, which drive the Payback section.
struct SystemCostsForm: View {
    let currency: String
    let onSave: (SystemCostsWriteRequest) async -> String?

    @Environment(\.dismiss) private var dismiss
    @State private var model: SystemCostsModel

    init(
        costs: SystemCostsDTO?,
        batteryStartDay: String?,
        hasPowerwall: Bool,
        timeZone: TimeZone,
        currency: String,
        onSave: @escaping (SystemCostsWriteRequest) async -> String?
    ) {
        self.currency = currency
        self.onSave = onSave
        _model = State(initialValue: SystemCostsModel(draft: SystemCostsDraft(
            costs: costs, batteryStartDay: batteryStartDay, hasPowerwall: hasPowerwall, timeZone: timeZone
        )))
    }

    var body: some View {
        NavigationStack {
            Form {
                CostComponentSection(
                    title: "Solar",
                    component: $model.draft.solar,
                    timeZone: model.draft.timeZone,
                    currency: currency,
                    footer: model.draft.hasPowerwall ? nil : Self.footer
                )
                if model.draft.hasPowerwall {
                    CostComponentSection(
                        title: "Powerwall",
                        component: $model.draft.powerwall,
                        timeZone: model.draft.timeZone,
                        currency: currency,
                        footer: Self.footer
                    )
                }
                if let message = model.message {
                    Section {
                        Text(message)
                            .font(.footnote)
                            .foregroundStyle(.red)
                    }
                }
            }
            .disabled(model.isSaving)
            .navigationTitle("System Costs")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                        .disabled(model.isSaving)
                }
                ToolbarItem(placement: .confirmationAction) {
                    ToolbarBusyButton(
                        title: "Save", busyTitle: "Saving", isBusy: model.isSaving,
                        isEnabled: model.draft.request != nil
                    ) {
                        Task { if await model.submit(onSave) { dismiss() } }
                    }
                }
            }
        }
        .interactiveDismissDisabled(model.isSaving)
    }

    private static let footer = "Paying off a loan? Enter the total you’ll pay over the loan as the price. "
        + "The tax credit is counted on the price after rebates. Everyone on this site sees these costs."
}

/// One component's rows: install day, price, credit, incentives and the net cost.
private struct CostComponentSection: View {
    let title: String
    @Binding var component: SystemCostsDraft.Component
    let timeZone: TimeZone
    let currency: String
    let footer: String?

    private var latestDay: Date {
        let today = RatePlanTimelineFormatting.formatYMD(Date(), in: timeZone)
        return RatePlanTimelineFormatting.parseYMD(today, in: timeZone) ?? Date()
    }

    var body: some View {
        Section {
            installRow
            amountRow("Price", value: $component.price)
            Toggle("Federal Tax Credit", isOn: Binding(
                get: { component.taxCreditPercent != nil },
                set: { component.setTaxCreditOn($0) }
            ))
            if component.taxCreditPercent != nil {
                HStack {
                    Text("Tax Credit Rate")
                    Spacer()
                    TextField("30", value: Binding(
                        get: { component.taxCreditPercent ?? 0 },
                        set: { component.setTaxCredit($0) }
                    ), format: .number.precision(.fractionLength(0 ... 2)))
                        .keyboardType(.decimalPad)
                        .multilineTextAlignment(.trailing)
                        .frame(maxWidth: 120)
                    Text("%")
                        .foregroundStyle(.secondary)
                }
            }
            amountRow("Rebates and Incentives", value: $component.incentives)
            if let netCost = component.netCost {
                LabeledContent("Net Cost", value: SavingsPresentation.aboutAmount(netCost, currency: currency))
            }
        } header: {
            Text(title)
        } footer: {
            if let footer {
                Text(footer)
            }
        }
    }

    @ViewBuilder private var installRow: some View {
        if let day = component.installDay {
            DatePicker("Installed", selection: installDate(day), in: ...latestDay, displayedComponents: .date)
                .environment(\.calendar, calendar)
                .environment(\.timeZone, timeZone)
        } else {
            Button("Set Install Date") { component.setInstallDay(today) }
        }
    }

    private var calendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        return calendar
    }

    private var today: String {
        RatePlanTimelineFormatting.formatYMD(Date(), in: timeZone)
    }

    private func installDate(_ day: String) -> Binding<Date> {
        Binding(
            get: { RatePlanTimelineFormatting.parseYMD(day, in: timeZone) ?? latestDay },
            set: { component.setInstallDay(RatePlanTimelineFormatting.formatYMD($0, in: timeZone)) }
        )
    }

    private func amountRow(_ label: LocalizedStringKey, value: Binding<Double?>) -> some View {
        HStack {
            Text(label)
            Spacer()
            TextField(
                "0",
                value: value,
                format: .currency(code: currency).precision(.fractionLength(0 ... 2))
            )
            .keyboardType(.decimalPad)
            .multilineTextAlignment(.trailing)
            .frame(maxWidth: 140)
        }
    }
}

#Preview {
    SystemCostsForm(
        costs: nil,
        batteryStartDay: "2024-03-04",
        hasPowerwall: true,
        timeZone: TimeZone(identifier: "America/Los_Angeles") ?? .current,
        currency: "USD",
        onSave: { _ in nil }
    )
}
