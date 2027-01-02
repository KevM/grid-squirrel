import Foundation
@testable import PWUsage
import Testing

struct BundledEnvironmentTests {
    @Test("The app resolves the origin supplied by its built Info.plist without an environment override")
    func readsConfiguredOrigin() throws {
        let value = try #require(Bundle.main.object(forInfoDictionaryKey: "PWUSAGE_API_ORIGIN") as? String)
        let configured = try AppConfiguration.fromBundle(environment: [:])
        #expect(configured.initializationError == nil)
        #expect(configured.apiOrigin.absoluteString == value)
        #expect(AppVersion().displayString != nil)
    }
}
