@testable import PWUsage
import SwiftUI
import Testing

struct SmartShiftToolbarTests {
    @MainActor
    @Test("The job picker fits a toolbar with a long name and a scrolled answer")
    func toolbarSpace() {
        let jobs = [SmartShiftJobMenu.Item(id: "car", name: "Family car with a long name",
                                           symbol: "car", answer: nil),
                    SmartShiftJobMenu.Item(id: "pump", name: "Pool pump", symbol: "drop", answer: nil)]
        for width in [140, 420] {
            let menu = SmartShiftTitleMenu(jobs: jobs, selectedID: "car", answerInBar: "Plug in after practice",
                                           onSelect: { _ in }, onManage: {})
                .environment(\.horizontalSizeClass, width == 140 ? .compact : .regular)
                .environment(\.verticalSizeClass, .regular)
                .environment(\.dynamicTypeSize, .xLarge)
            let host = UIHostingController(rootView: menu)
            host.safeAreaRegions = []
            let size = host.sizeThatFits(in: CGSize(width: width, height: 100))
            #expect(size.width <= CGFloat(width))
            #expect(size.height == 44)
        }
    }
}
