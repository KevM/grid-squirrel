import Foundation
@testable import PWUsagePresentation
import Testing

@Suite("Upcoming Trips window layout")
struct EvTripsLayoutTests {
    private let portrait = CGSize(width: 834, height: 1194)
    private let landscape = CGSize(width: 1194, height: 834)

    @Test("Rotation and resizing use both dimensions, including narrow landscape windows")
    func windows() {
        #expect(EvTripsLayout(size: portrait, isPhone: false, isAccessibilitySize: false) == .stacked)
        #expect(EvTripsLayout(size: landscape, isPhone: false, isAccessibilitySize: false) == .split)
        #expect(EvTripsLayout(size: landscape, isPhone: false, isAccessibilitySize: true) == .stacked)
        let narrow = CGSize(width: 680, height: 550)
        #expect(EvTripsLayout(size: narrow, isPhone: false, isAccessibilitySize: false) == .stacked)
        #expect(EvTripsLayout(size: narrow, isPhone: true, isAccessibilitySize: false) == .split)
        #expect(EvTripsLayout(size: narrow, isPhone: true, isAccessibilitySize: true) == .sheet)
        let phone = CGSize(width: 390, height: 844)
        #expect(EvTripsLayout(size: phone, isPhone: true, isAccessibilitySize: false) == .sheet)
    }

    @Test("One trip leaves most of the map visible and many trips can expand without hiding it")
    func panel() {
        let layout = EvTripsLayout.stacked
        let one = layout.panelSize(in: portrait, tripCount: 1, rowHeight: 80, expanded: false)
        let many = layout.panelSize(in: portrait, tripCount: 12, rowHeight: 80, expanded: false)
        let expanded = layout.panelSize(in: portrait, tripCount: 12, rowHeight: 80, expanded: true)
        #expect(one.width == portrait.width)
        #expect(one.height < portrait.height / 4)
        #expect(one.height < many.height)
        #expect(many.height < portrait.height / 2)
        #expect(expanded.height > many.height)
        #expect(expanded.height < portrait.height * 0.7)
        let wide = EvTripsLayout.split.panelSize(in: landscape, tripCount: 1, rowHeight: 80, expanded: true)
        #expect(wide == CGSize(width: 380, height: landscape.height))
    }
}
