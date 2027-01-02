import PWUsageCore
import SwiftUI

/// The fixed plans a row's Change offers, plus Enter rates myself. Fed by the utility's plans in the
/// editor and by the year's fixed plans in the guide; the caller decides what choosing one does.
struct FixedComparisonPicker: View {
    let options: [FixedComparisonOption]
    let currency: String
    let utilityName: String?
    let onChoose: (FixedComparisonOption) -> Void
    let onEnterRates: () -> Void

    var body: some View {
        Form {
            Section {
                ForEach(options) { option in
                    Button { onChoose(option) } label: {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(option.name).foregroundStyle(.primary)
                            if let rate = option.rateText(currency: currency) {
                                Text(rate).font(.subheadline).foregroundStyle(.secondary)
                            }
                            if option.isDefault {
                                Text(RatePlanHistoryPresentation.standardPill)
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                        }
                    }
                }
            } header: {
                Text(utilityName.map { "\($0) Fixed Plans" } ?? "Fixed Plans")
            } footer: {
                Text(FixedComparisonPresentation.pickerFooter)
            }
            Section {
                Button(FixedComparisonPresentation.enterRatesTitle, action: onEnterRates)
            } footer: {
                Text(FixedComparisonPresentation.footer)
            }
        }
    }
}
