import Foundation
import Observation

@MainActor
@Observable
final class UtilityPickerModel {
    static let saveFailureMessage = "Couldn’t save your utility. Check your connection and try again."
    static let searchFailureMessage = "Couldn’t search utilities. Check your connection and try again."

    let search: UtilitySearchModel
    let submission: PickerSubmission<Void>
    private let setUtility: @MainActor (String) async throws -> Void
    private let skipUtility: @MainActor () async throws -> Void
    private var snapshot: UtilitySearchModel.State?

    init(
        debounce: Duration = .milliseconds(300),
        confirmationHold: Duration = PickerChoice.defaultConfirmationHold,
        search: @escaping @MainActor (String) async throws -> [String],
        setUtility: @escaping @MainActor (String) async throws -> Void,
        skipUtility: @escaping @MainActor () async throws -> Void
    ) {
        self.search = UtilitySearchModel(debounce: debounce, search: search)
        submission = PickerSubmission(confirmationHold: confirmationHold)
        self.setUtility = setUtility
        self.skipUtility = skipUtility
    }

    /// Freeze the tapped row until confirmation finishes. On failure reveal any newer results.
    var searchState: UtilitySearchModel.State { snapshot ?? search.state }

    var showsResultsHeader: Bool {
        if case .results = searchState { return true }
        return false
    }

    var searchMessage: String? {
        switch searchState {
        case .empty(let query): "No utilities match “\(query)”."
        case .failed: Self.searchFailureMessage
        case .idle, .results: nil
        }
    }

    func select(_ name: String) async {
        await finish(choosing: name) { try await setUtility(name) }
    }

    func skip() async {
        await finish(choosing: nil, save: skipUtility)
    }

    private func finish(choosing name: String?, save: @MainActor () async throws -> Void) async {
        guard submission.canSubmit else { return }
        snapshot = search.state
        await submission.submit(id: name, failureMessage: Self.saveFailureMessage, save: save)
        if submission.isDone {
            search.cancel()
        } else {
            snapshot = nil
        }
    }
}
