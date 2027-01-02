import Foundation
@testable import PWUsagePresentation
import Testing

@Suite("App Version Tests")
struct AppVersionTests {
    @Test("Appends the build number to the marketing version")
    func appendsBuildNumber() {
        let version = AppVersion(info: ["CFBundleShortVersionString": "1.0.0", "CFBundleVersion": "14"])

        #expect(version.displayString == "1.0.0.14")
    }

    @Test("Shows the marketing version alone when the build number is missing")
    func marketingVersionOnly() {
        let version = AppVersion(info: ["CFBundleShortVersionString": "1.0.0"])

        #expect(version.displayString == "1.0.0")
    }

    @Test("Shows the build number alone when the marketing version is missing")
    func buildNumberOnly() {
        let version = AppVersion(info: ["CFBundleVersion": "14"])

        #expect(version.displayString == "14")
    }

    @Test("Is nil when the bundle declares neither")
    func neitherDeclared() {
        #expect(AppVersion(info: [:]).displayString == nil)
        #expect(AppVersion(info: ["CFBundleShortVersionString": " ", "CFBundleVersion": ""]).displayString == nil)
    }
}

@Suite("About environment")
struct AboutEnvironmentTests {
    @Test(arguments: ["pwusage.fm.rodeo", "gridsquirrel.app:443"])
    func productionHidesServer(host: String) throws {
        let origin = try #require(URL(string: "https://\(host)"))
        let environment = AboutEnvironment(apiOrigin: origin)
        #expect(environment.name == "Production")
        #expect(environment.server == nil)
    }

    @Test(arguments: ["beta.gridsquirrel.app", "pwusagebeta.fm.rodeo"])
    func betaAliases(host: String) throws {
        let origin = try #require(URL(string: "https://\(host)"))
        let environment = AboutEnvironment(apiOrigin: origin)
        #expect(environment.name == "Beta")
        #expect(environment.server == host)
    }

    @Test(arguments: ["localhost:5173", "sandbox.example.ts.net", "beta.gridsquirrel.app.example.org"])
    func devShowsHostAndPort(host: String) throws {
        let origin = try #require(URL(string: "https://\(host)"))
        let environment = AboutEnvironment(apiOrigin: origin)
        #expect(environment.name == "Dev")
        #expect(environment.server == host)
    }

    @Test func demoHasNoServer() {
        let environment = AboutEnvironment(apiOrigin: nil)
        #expect(environment.name == "Demo")
        #expect(environment.server == nil)
    }
}

struct AboutDestinationTests {
    @Test(arguments: ["http://gridsquirrel.app", "https://gridsquirrel.app:8443", "http://beta.gridsquirrel.app"])
    func nonstandardOriginShowsDevelopmentServer(_ address: String) throws {
        let url = try #require(URL(string: address))
        let environment = AboutEnvironment(apiOrigin: url)
        #expect(environment.name == "Dev")
        #expect(environment.server == address.components(separatedBy: "://").last)
    }

    @Test("About links always point to the public site")
    func destinations() {
        #expect(AboutEnvironment.support.absoluteString == "https://gridsquirrel.app/support")
        #expect(AboutEnvironment.privacy.absoluteString == "https://gridsquirrel.app/privacy")
    }
}
