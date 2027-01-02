@testable import PWUsagePresentation
import Testing

@Suite("Sign-in presentation")
struct SignInPresentationTests {
    private let consentNote = "Tesla may ask you to allow Grid Squirrel. Your password stays with Tesla."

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

@Suite("Account sign-in decisions")
struct AccountSignInPresentationTests {
    private func form(
        step: EmailCodeModel.Step = .enterEmail, empty: Bool = true, sending: Bool = false,
        prompting: Bool = false, available: Bool = true
    ) -> AccountSignInPresentation {
        AccountSignInPresentation(
            step: step, emailIsEmpty: empty, emailWorking: sending,
            passkeyWorking: prompting, passkeysAvailable: available)
    }

    @Test("Only an untouched, idle email form can start an automatic prompt in the foreground")
    func automaticPrompt() {
        #expect(form().canStartPrompt(allowed: true, foreground: true))
        #expect(!form().canStartPrompt(allowed: false, foreground: true))
        #expect(!form().canStartPrompt(allowed: true, foreground: false))
        for state in [form(empty: false), form(sending: true), form(available: false),
                      form(step: .enterCode(challengeID: "id")), form(step: .done)] {
            #expect(!state.canStartPrompt(allowed: true, foreground: true))
        }
    }

    @Test("The system sheet can take focus without starting another prompt")
    func activeSheet() {
        let state = form(prompting: true)
        #expect(state.keepsPromptActive(allowed: true, foreground: false))
        #expect(!state.keepsPromptActive(allowed: false, foreground: false))
        #expect(!state.canStartPrompt(allowed: true, foreground: true))
        #expect(!state.canTryDemo)
    }

    @Test("Account notices and alternate actions belong to email entry")
    func codeStep() {
        #expect(form().message(passkey: nil, notice: "notice") == "notice")
        #expect(form().message(passkey: "error", notice: "notice") == "error")
        #expect(form().canTryDemo)
        let state = form(step: .enterCode(challengeID: "id"))
        #expect(!state.canTryDemo)
        #expect(!state.showsPasskey)
        #expect(state.message(passkey: nil, notice: "notice") == nil)
    }
}
