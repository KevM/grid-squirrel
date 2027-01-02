import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

@MainActor
@Suite("Solar System editing")
struct SolarSystemEditingTests {
    private let point = SolarHomeLocation(latitude: 37.78, longitude: -122.42, source: .device)
    private let suggestion = HomeLocationSuggestion(id: "one", title: "Home", subtitle: "")

    @Test("A second action cannot submit a pin while a suggestion is resolving")
    func resolvingSuggestion() async {
        let editor = HomeLocationEditor(current: { true }, locate: { .failed }, save: { _ in .shared })
        await editor.choose(suggestion) { choice in
            #expect(editor.work == .suggestion(choice.id))
            let submitted = await editor.submit(pin: point)
            #expect(!submitted)
            return point
        }
        #expect(editor.mapStart?.latitude == point.latitude)
        #expect(editor.mapStart?.longitude == point.longitude)
        #expect(!editor.isWorking)
    }

    @Test("An address lookup cannot open the map for another home")
    func staleLookup() async {
        var current = true
        let editor = HomeLocationEditor(current: { current }, locate: { .shared }, save: { _ in .shared })
        await editor.choose(suggestion) { _ in
            current = false
            return point
        }
        #expect(editor.mapStart == nil)
        #expect(await editor.submit() == false)
    }

    @Test("A failed lookup can be retried with a current location or a pin")
    func retries() async {
        let editor = HomeLocationEditor(current: { true }, locate: { .denied }, save: { pin in
            pin == point ? .shared : .failed
        })
        await editor.choose(suggestion) { _ in throw HomeLocationSearchError.notFound }
        #expect(editor.outcome == .unavailable)
        #expect(await editor.submit() == false)
        #expect(editor.outcome == .denied)
        #expect(await editor.submit(pin: point))
        #expect(editor.outcome == nil)
    }

    @Test("A failed pin save returns to the picker")
    func pinFailure() async {
        let editor = HomeLocationEditor(current: { true }, locate: { .shared }, save: { _ in .failed })
        editor.mapStart = .init(latitude: nil, longitude: nil)
        #expect(await editor.submit(pin: point) == false)
        #expect(editor.mapStart == nil)
        #expect(editor.outcome == .failed)
    }

    @Test("A failed review keeps the draft, allows a retry and blocks nested saves")
    func reviewRetry() async {
        let model = ManualLayoutEditorModel(initial: nil, detected: nil)
        model.addSystem()
        let draft = model.draft
        model.isReviewing = true
        let success = await model.submit { layout in
            #expect(layout == draft)
            #expect(model.isSaving)
            let duplicate = await model.submit { _ in true }
            #expect(!duplicate)
            return false
        }
        #expect(!success)
        #expect(model.didFailToSave)
        #expect(!model.isReviewing)
        #expect(model.draft == draft)
        let retry = await model.submit { $0 == draft }
        #expect(retry)
        #expect(!model.didFailToSave)
    }

    @Test("Only previously saved panels can be cleared, even after an invalid edit")
    func removal() async {
        let fresh = ManualLayoutEditorModel(initial: nil, detected: nil)
        let attempted = await fresh.submit(removing: true) { _ in true }
        #expect(!attempted)
        let saved = ManualLayoutEditorModel(initial: fresh.draft, detected: nil)
        saved.draft.systems = []
        let invalid = await saved.submit { _ in true }
        #expect(!invalid)
        let removed = await saved.submit(removing: true) { $0 == nil }
        #expect(removed)
    }

    @Test("The editor always keeps one system and stops at the server limit")
    func systemLimits() throws {
        let model = ManualLayoutEditorModel(initial: nil, detected: nil)
        let first = try #require(model.draft.systems.first)
        model.remove(first)
        #expect(model.draft.systems.count == 1)
        for _ in 0 ..< 12 { model.addSystem() }
        #expect(model.draft.systems.count == 10)
        model.remove(first)
        #expect(model.draft.systems.count == 9)
    }

    @Test("A cost edit clears the previous server error and revalidates before retry")
    func costsRetry() async {
        let model = SystemCostsModel(draft: SystemCostsDraft(
            costs: nil, batteryStartDay: nil, hasPowerwall: false, timeZone: .gmt))
        model.draft.solar.price = 1200
        let first = await model.submit { request in
            #expect(request.solar?.price == 1200)
            let duplicate = await model.submit { _ in nil }
            #expect(!duplicate)
            return "Try again"
        }
        #expect(!first)
        #expect(model.message == "Try again")
        model.draft.solar.incentives = 1500
        #expect(model.message == "Rebates and incentives can’t be more than the price.")
        let invalid = await model.submit { _ in nil }
        #expect(!invalid)
        model.draft.solar.incentives = 500
        #expect(model.message == nil)
        let success = await model.submit { _ in nil }
        #expect(success)
        #expect(!model.isSaving)
    }
}
