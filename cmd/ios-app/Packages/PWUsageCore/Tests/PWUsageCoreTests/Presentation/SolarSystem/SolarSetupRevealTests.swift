@testable import PWUsagePresentation
import Testing

@Suite("Solar setup reveal state")
struct SolarSetupRevealTests {
    @Test("An on-screen reveal survives a refresh until the user leaves")
    func watching() {
        var reveal = SolarSetupReveal()
        reveal.update(owed: true, watching: true)
        reveal.update(owed: false, watching: true)
        #expect(reveal.isVisible)
        reveal.update(owed: false, watching: false)
        #expect(!reveal.isVisible)
    }

    @Test("An acknowledgement consumes the reveal until the server clears it")
    func acknowledged() {
        var reveal = SolarSetupReveal()
        reveal.update(owed: true, watching: true)
        let first = reveal.dismiss()
        let second = reveal.dismiss()
        #expect(first && !second)
        reveal.update(owed: true, watching: true)
        #expect(!reveal.isVisible)
        reveal.complete(succeeded: true)
        reveal.update(owed: true, watching: true)
        #expect(!reveal.isVisible)
        reveal.update(owed: false, watching: true)
        reveal.update(owed: true, watching: true)
        #expect(reveal.isVisible)
    }

    @Test("Only one read takes the retry after a failed acknowledgement")
    func retry() {
        var reveal = SolarSetupReveal()
        reveal.update(owed: true, watching: true)
        _ = reveal.dismiss()
        reveal.complete(succeeded: false)
        let first = reveal.takeRetry()
        let next = reveal.takeRetry()
        #expect(first && !next)
        #expect(!reveal.isVisible)
        reveal.complete(succeeded: true)
        let afterSuccess = reveal.takeRetry()
        #expect(!afterSuccess)
    }

    @Test("A cleared server flag drops the outstanding retry")
    func cleared() {
        var reveal = SolarSetupReveal()
        reveal.update(owed: true, watching: true)
        _ = reveal.dismiss()
        reveal.complete(succeeded: false)
        reveal.update(owed: false, watching: false)
        let retry = reveal.takeRetry()
        #expect(!retry)
    }
}
