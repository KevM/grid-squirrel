import Foundation
import PWUsageCore
import Testing

struct SiteCountryCatalogTests {
    private let catalog = SiteCountryCatalog(locale: Locale(identifier: "en_US"))

    @Test func likelyCountriesLeadWithoutDuplicates() {
        let codes = catalog.matching("  ").map(\.code)
        #expect(codes.prefix(4) == ["US", "AU", "CA", "DE"])
        #expect(Set(codes).count == codes.count)
        #expect(codes.count > 200)
    }

    @Test func acceptsLocalizedNameAndExactCode() {
        #expect(catalog.matching("  canad\n").map(\.code) == ["CA"])
        #expect(catalog.matching("mx").map(\.code) == ["MX"])
        #expect(catalog.matching("no country here").isEmpty)
    }

    @Test func preservesLocationOrderWithoutGuessing() {
        let nearby = catalog.suggestions(for: .nearBorder(candidates: ["CA", "US"]))
        #expect(nearby.map(\.code) == ["CA", "US"])
        #expect(catalog.suggestions(for: .resolved(countryCode: "US")).first?.name == "United States")
        #expect(catalog.suggestions(for: .noLocation).isEmpty)
        #expect(catalog.suggestions(for: .unresolved).isEmpty)
    }
}
