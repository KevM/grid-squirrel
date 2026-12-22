import SwiftUI

/// Sheet for choosing the utility whose public rates estimate days without a rate plan.
struct UtilityPickerView: View {
    @Bindable var model: UtilityPickerModel
    @State private var hasSearched = false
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
            .searchable(text: $model.query, placement: searchPlacement, prompt: "Search utilities")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
            }
            .onChange(of: model.searchState, initial: true) { _, state in
                if state != .idle { hasSearched = true }
            }
            .onChange(of: model.isDone) { _, isDone in
                if isDone { dismiss() }
            }
            .onDisappear { model.cancelSearch() }
        }
        .presentationDetents(dynamicTypeSize.isAccessibilitySize ? [.large] : [.medium, .large])
    }

    private var searchPlacement: SearchFieldPlacement {
        if #available(iOS 26, *) {
            return .automatic
        }
        return .navigationBarDrawer(displayMode: .always)
    }

    private var resultsSection: some View {
        Section {
            resultRows
        } header: {
            if case .results = model.searchState {
                Text("Utilities")
            }
        } footer: {
            if hasSearched {
                Button {
                    Task { await model.skip() }
                } label: {
                    Text("My Utility Is Not Listed")
                        .font(.subheadline.weight(.medium))
                        .multilineTextAlignment(.center)
                }
                .buttonStyle(.bordered)
                .controlSize(.large)
            } else {
                Text("""
                We use [public utility rates](https://apps.openei.org/USURDB/) to estimate bills. \
                Only the utility name is sent, never your location.
                """)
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
