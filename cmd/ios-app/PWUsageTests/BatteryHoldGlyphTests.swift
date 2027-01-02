@testable import PWUsage
import Testing
import UIKit

struct BatteryHoldGlyphTests {
    @Test("The Live Activity is branded with the squirrel; Control Center keeps its own symbol")
    func glyph() {
        #expect(BatteryHoldActivityPresentation.glyphName == "squirrel-glyph")
        #expect(BatteryHoldControlIdentity.symbolName == "bolt.batteryblock")
    }

    @Test("The squirrel glyph ships as a template image")
    func glyphAsset() throws {
        let image = try #require(UIImage(named: BatteryHoldActivityPresentation.glyphName))
        #expect(image.renderingMode == .alwaysTemplate)
        #expect(image.size == CGSize(width: 24, height: 24))
    }
}
