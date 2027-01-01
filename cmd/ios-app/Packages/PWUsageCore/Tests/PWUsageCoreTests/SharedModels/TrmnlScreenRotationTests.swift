import PWUsageCore
import Testing

@Suite("TRMNL screen rotation")
struct TrmnlScreenRotationTests {
    private func screen(_ id: String) -> TrmnlManagedScreen {
        .init(id: id, name: "old", componentConfig: .newScreen)
    }

    @Test("Invalid rotations cannot be saved over the device")
    func invalid() {
        #expect(TrmnlScreenRotation([], current: 0) == nil)
        #expect(TrmnlScreenRotation([screen("a"), screen("a")], current: 1) == nil)
        #expect(TrmnlScreenRotation(["a", "b", "c", "d"].map(screen), current: 0) == nil)
    }

    @Test("Device position is clamped when the server's rotation changes", arguments: [Int.min, -1, 0, 1, 2, Int.max])
    func clamped(position: Int) throws {
        let rotation = try #require(TrmnlScreenRotation([screen("a"), screen("b")], current: position))
        #expect(rotation.selected.id == (position > 0 ? "b" : "a"))
        #expect(rotation.screens.map(\.name) == ["Screen 1", "Screen 2"])
    }

    @Test("Out of range moves and selections preserve the draft", arguments: [Int.min, -2, 3, Int.max])
    func outOfBounds(offset: Int) throws {
        var rotation = try #require(TrmnlScreenRotation([screen("a"), screen("b")], current: 1))
        let before = rotation
        let selected = rotation.select(offset)
        let moved = rotation.moveSelected(by: offset)
        #expect(!selected && !moved)
        #expect(rotation == before)
    }

    @Test("Settings travel with the selected screen through a reorder")
    func reordered() throws {
        var rotation = try #require(TrmnlScreenRotation([screen("a"), screen("b")], current: 0))
        rotation.update { $0.showEstimatedBill = true }
        let moved = rotation.moveSelected(by: 1)
        #expect(moved)
        #expect(rotation.screens.map(\.id) == ["b", "a"])
        #expect(rotation.selected.name == "Screen 2")
        #expect(rotation.selected.componentConfig.showEstimatedBill)
        #expect(!rotation.screens[0].componentConfig.showEstimatedBill)
    }

    @Test("A duplicate identifier cannot replace a screen or take its selection")
    func duplicate() throws {
        var rotation = try #require(TrmnlScreenRotation([screen("a"), screen("b")], current: 0))
        let before = rotation
        let added = rotation.add(id: "b")
        #expect(!added)
        #expect(rotation == before)
    }

    @Test("Deleting selects the next screen or the last remaining screen", arguments: [0, 1, 2])
    func deletion(index: Int) throws {
        var rotation = try #require(TrmnlScreenRotation(["a", "b", "c"].map(screen), current: index))
        let removed = rotation.deleteSelected()
        #expect(removed)
        #expect(rotation.selected.id == ["b", "c", "b"][index])
        #expect(rotation.screens.map(\.name) == ["Screen 1", "Screen 2"])
    }

    @Test("Repeated additions and removals stop at device limits")
    func limits() throws {
        var rotation = try #require(TrmnlScreenRotation([screen("a")], current: 0))
        for id in ["b", "c", "d"] { _ = rotation.add(id: id) }
        #expect(rotation.selected.id == "c")
        #expect(!rotation.canAdd)
        for _ in 0 ..< 3 { _ = rotation.deleteSelected() }
        #expect(!rotation.canDelete)
        #expect(rotation.selected.id == "a")
    }
}
