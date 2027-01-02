import SwiftUI

extension SmartShiftDetailsView {
    /// One section per charge. A plan has no bank chart: the chart describes the on-device estimate, which
    /// can suggest a different time.
    @ViewBuilder
    func planSections(_ details: EvPlanDetails) -> some View {
        if details.charges.isEmpty {
            Section { Text("No charge is planned right now.").foregroundStyle(.secondary) }
        }
        ForEach(details.charges) { charge in
            Section(charge.title) {
                ForEach(charge.rows, id: \.label) { row in
                    LabeledContent(row.label, value: row.value)
                        .monospacedDigit()
                        .accessibilityElement(children: .combine)
                }
            }
        }
    }
}
