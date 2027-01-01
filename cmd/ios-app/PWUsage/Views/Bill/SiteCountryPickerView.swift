import PWUsageCore
import SwiftUI

/// Sheet for the owner to say which country their home is in, when the saved home location
/// can't settle it. Public utility rates only cover US homes.
struct SiteCountryPickerView: View {
    @Bindable var model: SiteCountryPickerModel
    var onPublicPlansAvailable: () -> Void = {}
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            RateSetupPickerList(submission: model.submission) {
                if !model.suggestions.isEmpty, model.query.isEmpty {
                    Section("Near Your Home") {
                        rows(model.suggestions)
                    }
                }
                Section {
                    rows(model.countries)
                } header: {
                    Text("Public utility rates are available for US homes. Your choice is used only for that.")
                } footer: {
                    Text("Your home’s location stays on this iPhone; only the country you choose is saved.")
                }
            }
            .navigationTitle("Your Home’s Country")
            .searchable(text: $model.query, prompt: "Search countries")
            .task { await model.load() }
            .onChange(of: model.outcome) { _, outcome in
                switch outcome {
                case .publicPlansAvailable: onPublicPlansAvailable()
                case .done: dismiss()
                case nil: break
                }
            }
        }
    }

    private func rows(_ options: [SiteCountryOption]) -> some View {
        ForEach(options) { option in
            RateSetupChoiceRow(
                id: option.code, choice: model.submission.choice, select: { await model.select(option) },
                label: {
                    Text(option.name).foregroundStyle(.primary)
                }
            )
        }
    }
}

#Preview("Near a border") {
    SiteCountryPickerView(model: SiteCountryPickerModel(
        inference: { .nearBorder(candidates: ["US", "CA"]) },
        save: { _ in throw CancellationError() }
    ))
}
