import SwiftUI

/// Sheet for choosing the utility whose public rates estimate days without a rate plan.
struct UtilityPickerView: View {
    @Bindable var model: UtilityPickerModel
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        NavigationStack {
            List {
                if let errorMessage = model.errorMessage {
                    Section {
                        Text(errorMessage)
                            .font(.footnote)
                            .foregroundStyle(.red)
                    }
                }
                resultsSection
            }
            // Blocks taps without dimming, so the chosen row's spinner and check stay readable.
            .allowsHitTesting(!model.isSaving)
            .navigationTitle("Your Utility")
            .navigationBarTitleDisplayMode(.inline)
            .searchable(text: $model.query, prompt: "Search utilities")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
            }
            .onChange(of: model.isDone) { _, isDone in
                if isDone { dismiss() }
            }
            .onDisappear { model.cancelSearch() }
        }
        .presentationDetents(dynamicTypeSize.isAccessibilitySize ? [.large] : [.medium, .large])
    }

    private var resultsSection: some View {
        Section {
            resultRows
        } footer: {
            VStack(alignment: .leading, spacing: 8) {
                Text("Your utility’s public rates help estimate bills and savings for days without a rate plan.")
                Text("Rates and utility names come from the OpenEI Utility Rate Database for US homes. "
                    + "Only the utility name is sent, never your location.")
                Button {
                    Task { await model.skip() }
                } label: {
                    Text("My Utility Isn’t Listed")
                        .font(.subheadline)
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.borderless)
                Text("Rate plans stay as they are. You can choose a utility later in Rate Plans.")
            }
        }
    }

    @ViewBuilder
    private var resultRows: some View {
        switch model.searchState {
        case .idle:
            EmptyView()
        case .results(let names):
            ForEach(names, id: \.self) { name in
                Button {
                    Task { await model.select(name) }
                } label: {
                    HStack {
                        Text(name)
                        Spacer(minLength: 8)
                        PickerChoiceMark(choice: model.choice, id: name)
                    }
                }
                .accessibilityAddTraits(model.choice?.id == name ? .isSelected : [])
            }
        case .empty(let query):
            Text("No utilities match “\(query)”.")
                .foregroundStyle(.secondary)
        case .failed:
            Text(UtilityPickerModel.searchFailureMessage)
                .foregroundStyle(.secondary)
        }
    }
}

#Preview("Before searching") {
    UtilityPickerView(model: UtilityPickerModel(
        search: { _ in ["Pacific Power"] },
        setUtility: { _ in },
        skipUtility: {}
    ))
}

#Preview("Searching") {
    let model = UtilityPickerModel(
        search: { _ in ["Pacific Gas & Electric", "Pacific Power", "PacifiCorp"] },
        setUtility: { _ in },
        skipUtility: {}
    )
    model.query = "pac"
    return UtilityPickerView(model: model)
}

#Preview("No matches") {
    let model = UtilityPickerModel(
        debounce: .milliseconds(1),
        search: { _ in [] },
        setUtility: { _ in },
        skipUtility: {}
    )
    model.query = "zzz"
    return UtilityPickerView(model: model)
}
