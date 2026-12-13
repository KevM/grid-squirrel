/// The words on the sign-in screen. Wording follows `docs/voice-and-terms.md`.
struct SignInPresentation: Equatable {
    let title: String
    let subtitle: String
    let buttonTitle: String
    /// Tesla's consent screen still names the app by its earlier name, so the note says so,
    /// and says where the password goes.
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
