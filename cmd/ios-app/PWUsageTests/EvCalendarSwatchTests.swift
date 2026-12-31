@testable import PWUsage
import SwiftUI
import Testing

@MainActor
struct EvCalendarSwatchTests {
    @Test func mapColorsFollowTripKeysAcrossCalendars() {
        let colors = SmartShiftTripPins.colors(
            calendars: [
                EvCalendarSettingsAPIStub.subscription(id: "work", color: "pink"),
                EvCalendarSettingsAPIStub.subscription(id: "family", color: "gold")
            ],
            trips: [("first", "family"), ("second", "work"), ("third", "family"), ("legacy", nil)])
        #expect(colors == ["first": EvCalendarColor.gold.tint, "second": .pink, "third": EvCalendarColor.gold.tint])
    }

    @Test(arguments: [ColorScheme.light, .dark])
    func choicesKeepDistinctColorsUnderAccentTint(_ scheme: ColorScheme) throws {
        let view = EvCalendarSwatches(selection: .constant(.gray))
            .tint(.cyan)
            .environment(\.colorScheme, scheme)
        let image = try #require(ImageRenderer(content: view).cgImage)
        let colors = EvCalendarColor.allCases
        #expect(image.width == 44 * colors.count)
        #expect(image.height == 44)
        let centers = try colors.indices.map { index in
            let rect = CGRect(x: 44 * index + 20, y: 20, width: 4, height: 4)
            let sample = try #require(image.cropping(to: rect))
            return try #require(UIImage(cgImage: sample).pngData())
        }
        #expect(Set(centers).count == colors.count)
    }
}
