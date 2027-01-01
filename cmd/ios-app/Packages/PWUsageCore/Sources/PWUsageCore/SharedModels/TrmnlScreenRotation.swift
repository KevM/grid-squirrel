/// A loaded device has one to three uniquely identified screens. Names follow
/// position, while selection follows the screen when the rotation changes.
public struct TrmnlScreenRotation: Equatable, Sendable {
    public private(set) var screens: [TrmnlManagedScreen]
    public private(set) var selectedIndex: Int

    public init?(_ screens: [TrmnlManagedScreen], current: Int) {
        guard (1 ... TrmnlManagedScreen.maxScreens).contains(screens.count),
              Set(screens.map(\.id)).count == screens.count else { return nil }
        self.screens = screens
        selectedIndex = min(max(current, 0), screens.count - 1)
        numberScreens()
    }

    public var selected: TrmnlManagedScreen { screens[selectedIndex] }
    public var canAdd: Bool { screens.count < TrmnlManagedScreen.maxScreens }
    public var canDelete: Bool { screens.count > 1 }

    public func canMove(by offset: Int) -> Bool {
        offset >= -selectedIndex && offset < screens.count - selectedIndex && offset != 0
    }

    public mutating func select(_ index: Int) -> Bool {
        guard screens.indices.contains(index) else { return false }
        selectedIndex = index
        return true
    }

    public mutating func update(_ change: (inout TrmnlComponentConfig) -> Void) {
        change(&screens[selectedIndex].componentConfig)
    }

    public mutating func add(id: String) -> Bool {
        guard canAdd, !screens.contains(where: { $0.id == id }) else { return false }
        screens.append(.init(id: id, name: "", componentConfig: .newScreen))
        selectedIndex = screens.count - 1
        numberScreens()
        return true
    }

    public mutating func deleteSelected() -> Bool {
        guard canDelete else { return false }
        screens.remove(at: selectedIndex)
        selectedIndex = min(selectedIndex, screens.count - 1)
        numberScreens()
        return true
    }

    public mutating func moveSelected(by offset: Int) -> Bool {
        guard canMove(by: offset) else { return false }
        screens.swapAt(selectedIndex, selectedIndex + offset)
        selectedIndex += offset
        numberScreens()
        return true
    }

    private mutating func numberScreens() {
        for index in screens.indices {
            screens[index].name = "Screen \(index + 1)"
        }
    }
}
