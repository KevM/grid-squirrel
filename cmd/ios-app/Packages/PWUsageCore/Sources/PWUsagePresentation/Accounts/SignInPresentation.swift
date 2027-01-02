/// The words on the sign-in screen. Wording follows `docs/voice-and-terms.md`.
struct SignInPresentation: Equatable {
    let title: String
    let subtitle: String
    let buttonTitle: String
    /// Says what Tesla's consent screen will call the app, and where the password goes.
    let consentNote: String

    private static let note = "\(Brand.Transition.signInNote) Your password stays with Tesla."

    /// The signed-out screen, and the one shown when the session expires.
    static let signIn = SignInPresentation(title: Brand.name,
                                           subtitle: Brand.tagline,
                                           buttonTitle: "Sign in with Tesla",
                                           consentNote: note)

    /// Shown when Tesla access lapses but the app session is still valid.
    static let reconnect = SignInPresentation(title: "Reconnect Tesla",
                                              subtitle: "Reconnect your Tesla account to update your energy data.",
                                              buttonTitle: "Reconnect Tesla",
                                              consentNote: note)
}

enum PasskeyOfferPresentation {
    static let title = "Save a passkey?"
    static let subtitle = "Sign in faster without waiting for an email code."
    static let buttonTitle = "Save Passkey"
    static let dismissTitle = "Not Now"
}

/// Keep the automatic prompt alive while the system sheet takes focus.
/// Eligibility to start it is stricter than the task's lifetime.
struct AccountSignInPresentation {
    let step: EmailCodeModel.Step
    let emailIsEmpty: Bool
    let emailWorking: Bool
    let passkeyWorking: Bool
    let passkeysAvailable: Bool

    var isBusy: Bool { emailWorking || passkeyWorking }
    var canTryDemo: Bool { step == .enterEmail && !isBusy }
    var showsPasskey: Bool { step == .enterEmail && passkeysAvailable }

    func message(passkey: String?, notice: String?) -> String? {
        passkey ?? (step == .enterEmail ? notice : nil)
    }

    func keepsPromptActive(allowed: Bool, foreground: Bool) -> Bool {
        allowed && (foreground || passkeyWorking)
    }

    func canStartPrompt(allowed: Bool, foreground: Bool) -> Bool {
        allowed && foreground && showsPasskey && emailIsEmpty && !isBusy
    }
}
