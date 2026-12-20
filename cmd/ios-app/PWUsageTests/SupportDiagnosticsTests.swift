import Foundation
@testable import PWUsage
import Testing

@Suite("Support diagnostics")
struct SupportDiagnosticsTests {
    private let system = OperatingSystemVersion(majorVersion: 26, minorVersion: 1, patchVersion: 0)

    @Test("Only a requested preview makes text available to share, until cancelled")
    func consent() {
        var diagnostics = SupportDiagnostics()
        let initiallyEmpty = diagnostics.report == nil
        #expect(initiallyEmpty)
        let version = AppVersion(info: [
            "CFBundleShortVersionString": "1.2.3",
            "CFBundleVersion": "42",
            "Other": "synthetic-password https://example.invalid/calendar 40.12,-71.12 Sample Home site-123"
        ])
        diagnostics.preview(version: version, system: system)
        let matches = diagnostics.report == """
        Grid Squirrel for iOS and iPadOS
        App version: 1.2.3.42
        OS version: 26.1.0
        """
        #expect(matches)
        diagnostics.cancel()
        let discarded = diagnostics.report == nil
        #expect(discarded)
    }

    @Test("Rejects unexpected text even inside version fields")
    func rejectsUnexpectedText() {
        let values = ["fake-password", "https://example.invalid/calendar", "40.12,-71.12", "Sample Home", "site-123"]
        for value in values {
            var diagnostics = SupportDiagnostics()
            diagnostics.preview(version: AppVersion(info: ["CFBundleVersion": value]), system: system)
            let expected = "Grid Squirrel for iOS and iPadOS\nApp version: Unknown\nOS version: 26.1.0"
            let matches = diagnostics.report == expected
            #expect(matches)
        }
    }
}
