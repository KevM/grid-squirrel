@testable import PWUsage
import Testing

@Suite("Sign-in presentation")
struct SignInPresentationTests {
    @Test("Sign-in leads with the name and tagline, and explains Tesla's consent screen")
    func signInUsesBrand() {
        let presentation = SignInPresentation.signIn
        #expect(presentation.title == Brand.name)
        #expect(presentation.subtitle == Brand.tagline)
        #expect(presentation.consentNote == Brand.Transition.signInNote)
        #expect(presentation.buttonTitle == "Sign in")
    }

    @Test("Reconnect keeps its own heading and still explains Tesla's consent screen")
    func reconnectKeepsHeading() {
        let presentation = SignInPresentation.reconnect
        #expect(presentation.title == "Reconnect Tesla")
        #expect(presentation.subtitle == "Reconnect your Tesla account to update your energy data.")
        #expect(presentation.buttonTitle == "Reconnect Tesla")
        #expect(presentation.consentNote == Brand.Transition.signInNote)
    }
}
