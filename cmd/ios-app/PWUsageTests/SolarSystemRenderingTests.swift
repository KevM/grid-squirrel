import Foundation
@testable import PWUsage
import PWUsageCore
import SwiftUI
import Testing

@MainActor
@Suite("Solar System rendering")
struct SolarSystemRenderingTests {
    @Test("Demo session provides active soiling, summer shading and multi-year aging")
    func demoSessionProvidesSolarHealth() async throws {
        let suiteName = "demo-solar-health-\(UUID().uuidString)"
        defer { DemoSession.tearDown(suiteName: suiteName) }
        let model = DemoSession.makeModel(suiteName: suiteName, timerInterval: nil, isDemo: true)
        let health = try #require(model.demoSolarHealth)
        try await eventually(timeout: .seconds(5)) {
            health.report != nil && !health.isRunning
        }
        let report = try #require(health.report)
        #expect(report.dirtLevel.isActive)
        #expect(report.changeOverTime.years.count == 3)
        #expect(report.shading.isShaded)
    }

    @Test func loadingLabelMatchesLandscapeInPortrait() throws {
        guard #available(iOS 26.0, *) else { return }
        let now = Date(timeIntervalSince1970: 1_793_642_400)
        let days = (1 ... 16).compactMap { offset -> SiteHistoryStatus.Day? in
            guard let day = SiteLocalDays.adding(-offset, to: "2026-11-02", timeZone: .gmt) else { return nil }
            return .init(day: day, type: offset <= 3 ? nil : (offset.isMultiple(of: 2) ? .cloudy : .clear))
        }
        let status = SiteHistoryStatus(
            scope: .init(accountScopeID: "account-a", siteID: "site-1"),
            onboarding: .init(phase: .active, nextAttemptAt: nil), throttledUntil: nil, result: nil,
            homeLocation: .init(latitude: 43.4, longitude: -87.9, source: .device),
            days: days, wedge: nil, isRevealOwed: false)
        let model = SolarSystemBannerModel(
            presentation: SiteHistoryPresentation(status: status, now: now), status: status)
        // Compare the same leading region with no dots in flight. The compass,
        // title and count should render identically even on a narrow phone.
        func label(width: CGFloat) throws -> Data {
            let view = SolarSystemBanner(model: model, clocks: .init(), onOpen: {})
                .frame(width: width, height: 48)
                .frame(width: 280, alignment: .leading)
                .clipped()
                .dynamicTypeSize(.large)
            let renderer = ImageRenderer(content: view)
            return try #require(renderer.uiImage?.pngData())
        }
        let landscape = try label(width: 640)
        for width: CGFloat in [320, 360, 390] {
            let portrait = try label(width: width)
            #expect(portrait == landscape)
        }
    }

    @Test func shadedPanelIsDarkerAfterColorResolution() {
        let normal = SIMD3<Double>(0.9, 0, 0.435)
        let panel = SolarSystemColors.panel
        let environment = EnvironmentValues()
        let lit = SolarSystemColors.shaded(panel, normal: normal).resolve(in: environment)
        let dark = SolarSystemColors.shaded(panel, normal: normal, isShaded: true).resolve(in: environment)
        #expect(dark.blue < lit.blue)
        #expect(dark.green < lit.green)
    }
}
