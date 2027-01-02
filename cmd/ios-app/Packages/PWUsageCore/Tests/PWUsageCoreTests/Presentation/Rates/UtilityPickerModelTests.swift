import Foundation
@testable import PWUsagePresentation
import Testing

/// Stands in for the utility search and mutation calls. A query can be answered at once, or held
/// open until the test resumes it, so stale-result ordering is exercised deterministically.
@MainActor
private final class UtilityStub {
    private(set) var searched: [String] = []
    private(set) var selected: [String] = []
    private(set) var skipCount = 0
    var immediate: [String: [String]] = [:]
    var pending: [String: CheckedContinuation<[String], any Error>] = [:]
    var saveGate: CheckedContinuation<Void, Never>?
    var holdSave = false
    var setFailure: (any Error)?

    func search(_ term: String) async throws -> [String] {
        searched.append(term)
        if let answer = immediate[term] { return answer }
        return try await withCheckedThrowingContinuation { pending[term] = $0 }
    }

    func setUtility(_ name: String) async throws {
        if holdSave { await withCheckedContinuation { saveGate = $0 } }
        if let setFailure { throw setFailure }
        selected.append(name)
    }

    func skipUtility() async throws {
        if holdSave { await withCheckedContinuation { saveGate = $0 } }
        if let setFailure { throw setFailure }
        skipCount += 1
    }

    func model(
        debounce: Duration = .milliseconds(5),
        confirmationHold: Duration = .zero
    ) -> UtilityPickerModel {
        UtilityPickerModel(
            debounce: debounce,
            confirmationHold: confirmationHold,
            search: { [self] term in try await search(term) },
            setUtility: { [self] name in try await setUtility(name) },
            skipUtility: { [self] in try await skipUtility() }
        )
    }
}

private struct StubFailure: Error {}

@MainActor
@Suite("Utility picker search and selection")
struct UtilityPickerModelTests {
    @Test("Fewer than two trimmed characters never search")
    func shortQueriesDoNotSearch() async throws {
        let stub = UtilityStub()
        let model = stub.model()
        model.search.query = " a "
        await model.search.task?.value
        #expect(stub.searched.isEmpty && model.searchState == .idle)
    }

    @Test("A query of two or more characters shows the debounced results")
    func debouncedSearchShowsResults() async {
        let stub = UtilityStub()
        stub.immediate["pac"] = ["Pacific Gas & Electric"]
        let model = stub.model()
        model.search.query = "pac"
        await model.search.task?.value
        #expect(model.searchState == .results(["Pacific Gas & Electric"]))
        #expect(stub.searched == ["pac"])
    }

    @Test("Duplicate utility names from the server show once, in their original order")
    func duplicateNamesAreDropped() async {
        let stub = UtilityStub()
        stub.immediate["pac"] = ["PacifiCorp", "Pacific Power", "PacifiCorp"]
        let model = stub.model()
        model.search.query = "pac"
        await model.search.task?.value
        #expect(model.searchState == .results(["PacifiCorp", "Pacific Power"]))
    }

    @Test("Typing quickly coalesces into one search for the latest query")
    func rapidTypingCoalesces() async {
        let stub = UtilityStub()
        stub.immediate["ab"] = ["AB Power"]
        stub.immediate["abc"] = ["ABC Power"]
        let model = stub.model(debounce: .milliseconds(10))
        model.search.query = "ab"
        let first = model.search.task
        model.search.query = "abc"
        await first?.value
        await model.search.task?.value
        #expect(model.searchState == .results(["ABC Power"]))
        #expect(stub.searched == ["abc"])
    }

    @Test("Refining a search keeps the current rows through debounce and until the response arrives")
    func refiningSearchKeepsResultsVisible() async throws {
        let stub = UtilityStub()
        stub.immediate["pa"] = ["Pacific Power", "Park Electric"]
        let model = stub.model()
        model.search.query = "pa"
        await model.search.task?.value
        #expect(model.searchState == .results(["Pacific Power", "Park Electric"]))

        let previous = model.searchState
        model.search.query = "pac"
        #expect(model.searchState == previous)
        try await eventually { stub.pending["pac"] != nil }
        #expect(model.searchState == previous)
        stub.pending["pac"]?.resume(returning: ["Pacific Power"])
        await model.search.task?.value
        #expect(model.searchState == .results(["Pacific Power"]))
    }

    @Test("A slower earlier query never overwrites a newer result")
    func staleSearchIsIgnored() async throws {
        let stub = UtilityStub()
        stub.immediate["abc"] = ["Newer"]
        let model = stub.model()
        model.search.query = "ab"
        try await eventually { stub.searched == ["ab"] }
        let previous = model.search.task
        model.search.query = "abc"
        await model.search.task?.value
        #expect(model.searchState == .results(["Newer"]))
        stub.pending["ab"]?.resume(returning: ["Older"])
        await previous?.value
        #expect(model.searchState == .results(["Newer"]))
    }

    @Test("Clearing the query below two characters clears the results at once")
    func shortQueryClearsResults() async {
        let stub = UtilityStub()
        stub.immediate["pac"] = ["Pacific Gas & Electric"]
        let model = stub.model()
        model.search.query = "pac"
        await model.search.task?.value
        #expect(model.searchState != .idle)
        model.search.query = "p"
        #expect(model.searchState == .idle)
    }

    @Test("A late result after the query drops below two characters never lands")
    func lateResultAfterShortQueryIsDropped() async throws {
        let stub = UtilityStub()
        let model = stub.model()
        model.search.query = "ab"
        try await eventually { stub.searched == ["ab"] }
        let previous = model.search.task
        model.search.query = "a"
        stub.pending["ab"]?.resume(returning: ["Late"])
        await previous?.value
        #expect(model.searchState == .idle)
    }

    @Test("A query with no matches says so with the query in curly quotes")
    func emptyResultNamesTheQuery() async {
        let stub = UtilityStub()
        stub.immediate["zzz"] = []
        let model = stub.model()
        model.search.query = "zzz"
        await model.search.task?.value
        #expect(model.searchState == .empty(query: "zzz"))
        #expect(model.searchMessage == "No utilities match “zzz”.")
        #expect(!model.showsResultsHeader)
    }

    @Test("A failed search is reported, not shown as an empty list")
    func failedSearchIsReported() async throws {
        let stub = UtilityStub()
        let model = stub.model()
        model.search.query = "pac"
        try await eventually { stub.searched == ["pac"] }
        stub.pending["pac"]?.resume(throwing: StubFailure())
        await model.search.task?.value
        #expect(model.searchState == .failed)
        #expect(model.searchMessage == UtilityPickerModel.searchFailureMessage)
    }

    @Test("Cancelling the search drops an in-flight answer")
    func cancelSearchDropsLateAnswer() async throws {
        let stub = UtilityStub()
        let model = stub.model()
        model.search.query = "pac"
        try await eventually { stub.searched == ["pac"] }
        let previous = model.search.task
        model.search.cancel()
        stub.pending["pac"]?.resume(returning: ["Pacific Gas & Electric"])
        await previous?.value
        #expect(model.searchState == .idle)
    }

    @Test("Choosing a utility saves it and marks the picker done")
    func selectingSavesAndFinishes() async {
        let stub = UtilityStub()
        let model = stub.model()
        await model.select("Pacific Gas & Electric")
        #expect(stub.selected == ["Pacific Gas & Electric"])
        #expect(model.submission.isDone)
        #expect(model.submission.errorMessage == nil)
    }

    @Test("A failed save shows a message and does not finish")
    func failedSelectKeepsPickerOpen() async {
        let stub = UtilityStub()
        stub.setFailure = StubFailure()
        let model = stub.model()
        await model.select("Pacific Gas & Electric")
        #expect(!model.submission.isDone)
        #expect(model.submission.errorMessage != nil)
        #expect(model.submission.choice == nil)
    }

    @Test("The chosen utility shows as saved for a moment before the picker finishes")
    func chosenUtilityIsShownBeforeFinishing() async throws {
        let stub = UtilityStub()
        let model = stub.model(confirmationHold: .milliseconds(300))
        var holdGate: CheckedContinuation<Void, Never>?
        model.submission.sleep = { _ in
            await withCheckedContinuation { holdGate = $0 }
        }
        let saving = Task { await model.select("Pacific Gas & Electric") }
        try await eventually { holdGate != nil }
        #expect(model.submission.choice == .saved("Pacific Gas & Electric"))
        #expect(!model.submission.isDone)
        #expect(model.submission.isSaving)
        holdGate?.resume()
        await saving.value
        #expect(model.submission.isDone)
    }

    @Test("A refined search cannot remove the selected row during confirmation")
    func retainedRowStaysChecked() async throws {
        let stub = UtilityStub()
        let model = try await pendingRefinement(stub)
        var confirmation: CheckedContinuation<Void, Never>?
        model.submission.sleep = { _ in await withCheckedContinuation { confirmation = $0 } }
        let save = Task { await model.select("Park Electric") }
        try await eventually { confirmation != nil }
        defer { confirmation?.resume() }
        stub.pending["pac"]?.resume(returning: ["Pacific Power"])
        await model.search.task?.value
        #expect(model.submission.choice == .saved("Park Electric"))
        #expect(model.searchState == .results(["Park Electric"]))
        confirmation?.resume()
        confirmation = nil
        await save.value
        #expect(model.submission.isDone)
    }

    @Test("A failed selection or skip reveals the refined results received while saving", arguments: [true, false])
    func failedSaveShowsRefinement(skip: Bool) async throws {
        let stub = UtilityStub()
        stub.holdSave = true
        stub.setFailure = StubFailure()
        let model = try await pendingRefinement(stub)
        let save = Task {
            if skip {
                await model.skip()
            } else {
                await model.select("Park Electric")
            }
        }
        try await eventually { stub.saveGate != nil }
        defer { stub.saveGate?.resume() }
        stub.pending["pac"]?.resume(returning: ["Pacific Power"])
        await model.search.task?.value
        #expect(model.searchState == .results(["Park Electric"]))
        stub.saveGate?.resume()
        stub.saveGate = nil
        await save.value
        #expect(model.searchState == .results(["Pacific Power"]))
        #expect(model.submission.errorMessage != nil)
    }

    private func pendingRefinement(_ stub: UtilityStub) async throws -> UtilityPickerModel {
        stub.immediate["pa"] = ["Park Electric"]
        let model = stub.model()
        model.search.query = "pa"
        await model.search.task?.value
        #expect(model.searchState == .results(["Park Electric"]))
        model.search.query = "pac"
        try await eventually { stub.pending["pac"] != nil }
        return model
    }

    @Test("Not listed skips the utility and finishes")
    func skippingFinishes() async {
        let stub = UtilityStub()
        let model = stub.model()
        await model.skip()
        #expect(stub.skipCount == 1)
        #expect(model.submission.isDone)
    }

    @Test("A failed skip shows a message and does not finish")
    func failedSkipKeepsPickerOpen() async {
        let stub = UtilityStub()
        stub.setFailure = StubFailure()
        let model = stub.model()
        await model.skip()
        #expect(!model.submission.isDone)
        #expect(model.submission.errorMessage != nil)
    }
}
