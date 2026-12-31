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

    @Test func tripWithoutCalendarKeepsEmphasisPair() {
        let pin = SelectedTripPin(calendarColor: nil)
        #expect(pin.fill == .emphasis)
        #expect(pin.glyph == .onEmphasis)
    }

    @Test(arguments: EvCalendarColor.allCases, [ColorScheme.light, .dark])
    func selectedPinContrast(color: EvCalendarColor, scheme: ColorScheme) {
        let pin = SelectedTripPin(calendarColor: color.tint)
        var environment = EnvironmentValues()
        environment.colorScheme = scheme
        // Compare the solid colors directly. The glyph shadow can darken nearby pixels in a screenshot.
        func luminance(_ color: Color) -> Float {
            let value = color.resolve(in: environment)
            return 0.2126 * value.linearRed + 0.7152 * value.linearGreen + 0.0722 * value.linearBlue
        }
        let glyph = luminance(pin.glyph)
        let fill = luminance(pin.fill)
        let ratio = (max(glyph, fill) + 0.05) / (min(glyph, fill) + 0.05)
        #expect(ratio >= 3)
    }
}
