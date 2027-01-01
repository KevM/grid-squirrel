@testable import PWUsageCore
import Testing

struct AuthorizedHomesTests {
    private let first = MobileSite(id: "a", name: "First", utility: "A")
    private let second = MobileSite(id: "b", name: "Second", utility: "B")
    private let third = MobileSite(id: "c", name: "Third", utility: "C")

    @Test("A destination overrides the visit but leaves the stored preference intact")
    func destination() {
        let homes = AuthorizedHomes([first, second, third])
        let result = homes.selection(savedID: "a", currentID: "b", destinationID: "c")
        #expect(result?.displayed == third)
        #expect(result?.savedID == "a")
        #expect(homes.selection(savedID: "a", currentID: "b", destinationID: "gone")?.displayed == second)
    }

    @Test("Missing preferences use server order, including when a visit is still valid")
    func fallback() {
        let homes = AuthorizedHomes([second, first])
        #expect(homes.selection(savedID: "gone")?.displayed == second)
        #expect(homes.selection(savedID: nil, currentID: "a")?.savedID == "b")
        #expect(AuthorizedHomes([]).selection(savedID: "a") == nil)
    }

    @Test("Membership updates notices without replacing settings, adding homes or changing order")
    func notices() {
        var remote = first.settingBillingDay(15)
        remote.homeAdminNoticeKey = "new"
        var installed = second
        installed.homeAdminNoticeKey = "old"
        var expected = first
        expected.homeAdminNoticeKey = "new"
        let homes = AuthorizedHomes([remote, third, second])
        #expect(homes.updatingNotices(in: [installed, first]) == [second, expected])
    }

    @Test("Loss of any installed home invalidates the complete snapshot")
    func revoked() {
        let homes = AuthorizedHomes([second])
        #expect(homes.updatingNotices(in: [first, second]) == nil)
        #expect(homes.removedNames(from: [third, second, first]) == ["Third", "First"])
    }
}
