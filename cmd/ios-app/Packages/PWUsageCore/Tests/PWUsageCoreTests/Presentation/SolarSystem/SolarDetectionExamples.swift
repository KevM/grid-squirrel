import PWUsageCore

enum SolarDetectionExamples {
    static func result(_ confidence: String) -> DetectedSolarLayout {
        DetectedSolarLayout(
            status: confidence == "low" ? .lowConfidence : .detected, confidence: confidence, reasons: [],
            planes: [
                .init(azimuth: 202, tilt: 22, dcKwp: 6.2, effectiveKw: 5.3, azimuthRange90: [190, 214],
                      tiltRange90: [20, 24]),
                .init(azimuth: 110, tilt: 18, dcKwp: 2.6, effectiveKw: 2.2, azimuthRange90: [90, 130],
                      tiltRange90: [15, 21])],
            acClipKw: nil, historyDays: 120, clearDays: 30, firstDay: nil, lastDay: nil)
    }
}
