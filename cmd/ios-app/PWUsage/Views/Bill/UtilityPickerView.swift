import SwiftUI

/// Sheet for choosing the utility whose public rates estimate days without a rate plan.
struct UtilityPickerView: View {
    let model: UtilityPickerModel
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        @Bindable var search = model.search
        NavigationStack {
            RateSetupPickerList(submission: model.submission) {
                resultsSection
            }
            .navigationTitle("Your Utility")
            .navigationBarTitleDisplayMode(.inline)
            .searchable(text: $search.query, placement: searchPlacement, prompt: "Search utilities")
            .onChange(of: model.submission.isDone) { _, isDone in
                if isDone { dismiss() }
            }
            .onDisappear { model.search.cancel() }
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
            if model.search.hasSearched {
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
                RateSetupChoiceRow(
                    id: name, choice: model.submission.choice,
                    select: { await model.select(name) },
                    label: { Text(name) }
                )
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
    model.search.query = "pac"
    return UtilityPickerView(model: model)
}

#Preview("No matches") {
    let model = UtilityPickerModel(
        debounce: .milliseconds(1),
        search: { _ in [] },
        setUtility: { _ in },
        skipUtility: {}
    )
    model.search.query = "zzz"
    return UtilityPickerView(model: model)
}
