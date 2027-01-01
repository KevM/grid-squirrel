import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@Suite("Automatic solar forecast invitation")
struct SolarAutomaticSettingsTests {
    private static let device = SolarHomeLocation(latitude: 1, longitude: 2, source: .device)

    @Test("The invitation is beta-only, ignores saved credentials and names the estimated case")
    func invitationKind() {
        let missing = MobileSolarLayoutResponse.enabled(location: nil, layout: nil, reason: .needsLocation)
        let estimated = MobileSolarLayoutResponse.enabled(
            location: SolarHomeLocation(latitude: 1, longitude: 2, source: .estimated), layout: nil, reason: .pending
        )
        let device = MobileSolarLayoutResponse.enabled(location: Self.device, layout: nil, reason: .pending)
        #expect(SolarLocationInvitation.kind(status: missing) == .missing)
        #expect(SolarLocationInvitation.kind(status: estimated) == .estimated)
        #expect(SolarLocationInvitation.kind(status: device) == nil)
        #expect(SolarLocationInvitation.kind(status: .disabled) == nil)
        #expect(SolarLocationInvitation.kind(status: nil) == nil)
        #expect(SolarLocationInvitation.kind(status: missing) == .missing)
        #expect(SolarLocationInvitation.Kind.estimated.message
            == "Your forecast uses an estimated location. Choose your home on a map to refine it.")
    }

    @Test("A dismissed invitation stays dismissed after relaunch, per account and site")
    func dismissalPersists() throws {
        let suite = "solar-invitation-\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let scope = SolarForecastSiteScope(accountScopeID: "account-a", siteID: "site-a")
        SolarLocationInvitation.Dismissals(defaults: defaults).dismiss(scope)
        let relaunched = SolarLocationInvitation.Dismissals(defaults: defaults)
        #expect(relaunched.isDismissed(scope))
        #expect(!relaunched.isDismissed(SolarForecastSiteScope(accountScopeID: "account-a", siteID: "site-b")))
    }
}
