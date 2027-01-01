import PWUsageCore
@testable import PWUsagePresentation
import Testing

@MainActor
@Suite("Trmnl preview navigation")
struct TrmnlScreenPositionTests {
    private func editor() -> TrmnlScreensEditorModel {
        let screens = ["a", "b", "c"].map {
            TrmnlManagedScreen(id: $0, name: $0, componentConfig: .newScreen)
        }
        return TrmnlScreensEditorModel(
            device: .fixture(screenIndex: 1, screenCount: 3), siteID: "home",
            api: TrmnlScreensAPIStub(screens: screens), saveDelay: .seconds(60))
    }

    @Test("A draft hides the on-device label until its save succeeds")
    func draftCaption() async {
        let model = editor()
        #expect(model.screenCaption.isEmpty)
        await model.load()
        let current = "Screen 2 of 3 · On the device now"
        #expect(model.screenCaption == current)
        model.update { $0.showLiveGrid.toggle() }
        #expect(model.screenCaption == "Screen 2 of 3")
        #expect(await model.flush())
        #expect(model.screenCaption == current)
        model.selectScreen(id: "c")
        #expect(model.screenCaption == "Screen 3 of 3")
    }

    @Test("Step buttons follow the intended screen even after reordering")
    func adjacentScreenIdentity() async {
        let model = editor()
        #expect(model.screenID(atOffset: 1) == nil)
        await model.load()
        let previous = model.screenID(atOffset: -1)
        #expect(previous == "a")
        #expect(model.screenID(atOffset: 1) == "c")
        model.moveSelectedScreen(by: -1)
        #expect(model.screenID(atOffset: -1) == nil)
        model.selectScreen(id: previous)
        #expect(model.selectedScreen?.id == "a")
        model.selectScreen(id: "c")
        #expect(model.screenID(atOffset: 1) == nil)
        #expect(await model.flush())
    }
}
