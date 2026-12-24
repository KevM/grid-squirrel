import Foundation
@testable import PWUsage
import SwiftUI
import Testing
import UIKit

@MainActor
@Suite("Battery hold navigation", .serialized)
struct BatteryHoldNavigationTests {
    @Test("The control's icon is a system symbol that exists")
    func controlSymbolIsSystemSymbol() {
        // The control ships a system symbol (see the README on custom glyphs). A
        // misspelled or unavailable system name renders blank with no error.
        #expect(UIImage(systemName: BatteryHoldControlIdentity.symbolName) != nil)
    }

    @Test("The control targets only this install's registered scheme")
    func controlScheme() throws {
        let types = try #require(Bundle.main.object(forInfoDictionaryKey: "CFBundleURLTypes") as? [[String: Any]])
        let schemes = types.flatMap { $0["CFBundleURLSchemes"] as? [String] ?? [] }
        let release = Brand.legacyURLScheme
        let debug = release + "-debug"
        let isDebugApp = Bundle.main.bundleIdentifier?.hasSuffix(".debug") == true
        let expected = isDebugApp ? debug : release
        let other = isDebugApp ? release : debug
        #expect(schemes == [expected])
        #expect(BatteryHoldLink.url(siteID: "home").scheme == expected)
        #expect(DashboardLink.url.scheme == expected)
        let foreign = try #require(URL(string: "\(other)://battery-hold?site=home"))
        #expect(BatteryHoldLink.siteID(from: foreign) == nil)
    }

    @Test("Site identifiers round trip without changing their meaning")
    func links() throws {
        for id in ["site-2", "a/b?c=d&e", "a space", "家"] {
            #expect(BatteryHoldLink.siteID(from: BatteryHoldLink.url(siteID: id)) == id)
        }
        let fragment = try #require(URL(string: "\(NavigationScheme.current)://battery-hold?site=a#other"))
        #expect(BatteryHoldLink.siteID(from: fragment) == nil)
    }

    @Test("Intent mailbox retains a cold-launch request and consumes each tap once")
    func coldLaunchMailbox() throws {
        let inbox = BatteryHoldNavigationInbox()
        let url = BatteryHoldLink.url(siteID: "site-2")
        inbox.send(url)
        #expect(inbox.take() == url)
        #expect(inbox.take() == nil)
        inbox.send(url)
        #expect(inbox.take() == url)
    }

    @Test("The app navigation intent only queues its explicit site")
    func intentRouting() async throws {
        let intent = OpenBatteryHoldIntent(site: .init(id: "site-2", name: "Second home"))
        #expect(intent.destinationURL == BatteryHoldLink.url(siteID: "site-2"))
    }

    @Test("Picker metadata replaces removed sites and clears on logout")
    func pickerStore() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = BatteryHoldControlSiteStore(fileURL: directory.appendingPathComponent("sites.json"))
        #expect(store.load().isEmpty)
        store.save([.init(id: "site-1", name: "Home"), .init(id: "site-2", name: "Cabin")])
        #expect(store.load().count == 2)
        store.save([.init(id: "site-2", name: "Cabin")])
        #expect(store.load().map(\.id) == ["site-2"])
        store.clear()
        #expect(store.load().isEmpty)
    }
}
