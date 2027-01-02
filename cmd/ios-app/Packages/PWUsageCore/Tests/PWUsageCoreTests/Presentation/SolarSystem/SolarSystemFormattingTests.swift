import PWUsageCore
@testable import PWUsagePresentation
import Testing

struct SolarSystemFormattingTests {
    @Test func onlyMissingValuesUseTheLargestDetectedPlane() {
        let face = ManualSolarFace(panelCount: 8, panelWatts: 399.7, azimuthDegrees: 90)
        let planes = [
            SolarLayoutPlane(azimuth: 180, tilt: 22, dcKwp: 5),
            SolarLayoutPlane(azimuth: 270, tilt: 30, dcKwp: 2)
        ]
        #expect(SolarSystemFormatting.faceSummary(face, detected: planes) == "8 × 400 W, E 90°, 22° tilt")
    }

    @Test func missingDetectionLeavesOnlyThePanelSize() {
        let face = ManualSolarFace(panelCount: 3, panelWatts: 350)
        #expect(SolarSystemFormatting.faceSummary(face, detected: []) == "3 × 350 W")
    }

    @Test func directionCountsUseTheCorrectVerb() {
        let flag = ManualLayoutFlag.directionCountDiffers(entered: 2, detected: 1)
        #expect(SolarSystemFormatting.message(for: flag) == "You entered 2 directions; 1 was found.")
    }
}
