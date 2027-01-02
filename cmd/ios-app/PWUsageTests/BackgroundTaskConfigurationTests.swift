import Foundation
@testable import PWUsage
import Testing

@MainActor
struct BackgroundTaskConfigurationTests {
    /// The on-device detection and onboarding tasks are gone; only the forecast refresh remains.
    @Test func onlyTheForecastRefreshIsPermitted() throws {
        let info = Bundle.main
        let permitted = try #require(
            info.object(forInfoDictionaryKey: "BGTaskSchedulerPermittedIdentifiers") as? [String])
        #expect(permitted == [BackgroundSolarForecastRefresh.identifier])
        let modes = try #require(info.object(forInfoDictionaryKey: "UIBackgroundModes") as? [String])
        #expect(!modes.contains("processing"))
    }
}
