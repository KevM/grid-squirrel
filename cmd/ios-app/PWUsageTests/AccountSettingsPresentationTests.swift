import Foundation
@testable import PWUsage
import Testing

@Suite("Account settings presentation")
struct AccountSettingsPresentationTests {
    private let origin = URL(string: "https://beta.gridsquirrel.app")!

    @Test("The Account row shows only when accounts are on")
    func accountRowOnlyWhenAccountsAreOn() {
        #expect(AccountSettingsPresentation.accountURL(accountsOn: true, isDemo: false, apiOrigin: origin)
            == URL(string: "https://beta.gridsquirrel.app/account"))
        #expect(AccountSettingsPresentation.accountURL(accountsOn: false, isDemo: false, apiOrigin: origin) == nil)
    }

    @Test("Deletion uses the configured origin even without account sign-in and excludes demo")
    func deletionURL() {
        #expect(AccountSettingsPresentation.deletionURL(isDemo: false, apiOrigin: origin)
            == URL(string: "https://beta.gridsquirrel.app/account-delete"))
        #expect(AccountSettingsPresentation.deletionURL(isDemo: true, apiOrigin: origin) == nil)
    }

    @Test("Only a lost Tesla connection needs a reconnect action in Account")
    func reconnectVisibility() {
        #expect(!AccountDetails.TeslaStatus.connected.showsReconnect)
        #expect(AccountDetails.TeslaStatus.disconnected.showsReconnect)
        #expect(AccountDetails.TeslaStatus.reconnect.showsReconnect)
    }

    @Test("The demo has no account")
    func demoHasNoAccount() {
        #expect(AccountSettingsPresentation.accountURL(accountsOn: true, isDemo: true, apiOrigin: origin) == nil)
    }
}
