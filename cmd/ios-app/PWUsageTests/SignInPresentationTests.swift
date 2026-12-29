@testable import PWUsage
import Testing

@Suite("Sign-in presentation")
struct SignInPresentationTests {
    private let consentNote = "Tesla will ask you to allow Grid Squirrel. Your password stays with Tesla."

    @Test("The offer describes saving a passkey without assuming how the user unlocks it")
    func passkeyOffer() {
        #expect(PasskeyOfferPresentation.title == "Save a passkey?")
        #expect(PasskeyOfferPresentation.subtitle == "Sign in faster without waiting for an email code.")
        #expect(PasskeyOfferPresentation.buttonTitle == "Save Passkey")
        #expect(PasskeyOfferPresentation.dismissTitle == "Not Now")
    }

    @Test("Sign-in leads with the name and tagline, and explains Tesla's consent screen")
    func signInUsesBrand() {
        let presentation = SignInPresentation.signIn
        #expect(presentation.title == Brand.name)
        #expect(presentation.subtitle == Brand.tagline)
        #expect(presentation.consentNote == consentNote)
        #expect(presentation.buttonTitle == "Sign in with Tesla")
    }

    @Test("Reconnect keeps its own heading and still explains Tesla's consent screen")
    func reconnectKeepsHeading() {
        let presentation = SignInPresentation.reconnect
        #expect(presentation.title == "Reconnect Tesla")
        #expect(presentation.subtitle == "Reconnect your Tesla account to update your energy data.")
        #expect(presentation.buttonTitle == "Reconnect Tesla")
        #expect(presentation.consentNote == consentNote)
    }
}
