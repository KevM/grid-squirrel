import LocalAuthentication
@testable import PWUsage
import Testing

@Suite("Sign-in presentation")
struct SignInPresentationTests {
    @Test("The passkey offer names only available biometrics", arguments: [
        (LABiometryType.touchID, "Use Touch ID next time?", "Use Touch ID"),
        (.faceID, "Use Face ID next time?", "Use Face ID"),
        (.none, "Use a passkey next time?", "Save a passkey")
    ])
    func passkeyOffer(biometry: LABiometryType, title: String, button: String) {
        let offer = PasskeyOfferPresentation(biometry: biometry)
        #expect(offer.title == title)
        #expect(offer.buttonTitle == button)
    }

    @Test("Sign-in leads with the name and tagline, and explains Tesla's consent screen")
    func signInUsesBrand() {
        let presentation = SignInPresentation.signIn
        #expect(presentation.title == Brand.name)
        #expect(presentation.subtitle == Brand.tagline)
        #expect(presentation.consentNote == "\(Brand.Transition.signInNote) Your password stays with Tesla.")
        #expect(presentation.buttonTitle == "Sign in with Tesla")
    }

    @Test("Reconnect keeps its own heading and still explains Tesla's consent screen")
    func reconnectKeepsHeading() {
        let presentation = SignInPresentation.reconnect
        #expect(presentation.title == "Reconnect Tesla")
        #expect(presentation.subtitle == "Reconnect your Tesla account to update your energy data.")
        #expect(presentation.buttonTitle == "Reconnect Tesla")
        #expect(presentation.consentNote == "\(Brand.Transition.signInNote) Your password stays with Tesla.")
    }
}
