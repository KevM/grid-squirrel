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

    @Test("Member since uses the account creation time and stays hidden on older servers")
    func membershipDate() throws {
        let data = Data(#"{"verified":true,"tesla":"connected","memberSince":1710072000000}"#.utf8)
        let details = try JSONDecoder().decode(AccountDetails.self, from: data)
        #expect(details.membershipDate == Date(timeIntervalSince1970: 1_710_072_000))
        let legacy = Data(#"{"verified":true,"tesla":"connected"}"#.utf8)
        #expect(try JSONDecoder().decode(AccountDetails.self, from: legacy).membershipDate == nil)
    }

    @Test("Tesla details distinguish a system date from the Powerwall installation")
    func equipmentSummary() throws {
        let data = Data(#"""
        {"verified":true,"tesla":"connected","powerwalls":{
            "a":{"count":2,"model":"Powerwall 3","installed":"2024-01-02"},
            "b":{"count":1,"systemDate":"2020-03-01"},
            "c":{"count":3}
        }}
        """#.utf8)
        let homes = try #require(JSONDecoder().decode(AccountDetails.self, from: data).powerwalls)
        let locale = Locale(identifier: "en_US")
        #expect(homes["a"]?.summary(locale: locale) == "2 × Powerwall 3 · Installed Jan 2, 2024")
        #expect(homes["b"]?.summary(locale: locale) == "1 Powerwall · System installed Mar 1, 2020")
        #expect(homes["c"]?.summary() == "3 Powerwalls")
        #expect(homes["other"] == nil)
    }

    @Test("The demo has no account")
    func demoHasNoAccount() {
        #expect(AccountSettingsPresentation.accountURL(accountsOn: true, isDemo: true, apiOrigin: origin) == nil)
    }
}
