import Foundation
@testable import PWUsagePresentation
import Testing

struct PasskeyPreferenceTests {
    @Test("The passkey hint persists for one server only")
    func preferenceScope() throws {
        let suite = "PasskeyPreference-\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let preference = PasskeyPreference(defaults: defaults, origin: "https://example.test")
        preference.isPreferred = true
        #expect(PasskeyPreference(defaults: defaults, origin: "https://example.test").isPreferred)
        #expect(!PasskeyPreference(defaults: defaults, origin: "https://beta.example.test").isPreferred)
    }
}
