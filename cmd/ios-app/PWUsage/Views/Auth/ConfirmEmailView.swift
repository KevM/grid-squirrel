import SwiftUI

/// Shown when the account's email is not confirmed yet.
struct ConfirmEmailView: View {
    @StateObject private var model: EmailCodeModel
    let isSigningOut: Bool
    let onSignOut: () -> Void

    init(model: @autoclosure @escaping () -> EmailCodeModel, isSigningOut: Bool, onSignOut: @escaping () -> Void) {
        _model = StateObject(wrappedValue: model())
        self.isSigningOut = isSigningOut
        self.onSignOut = onSignOut
    }

    var body: some View {
        AccountGateScaffold(
            title: "Confirm your email",
            subtitle: "Confirm an email address to keep using \(Brand.name). We'll send you a code.",
            usesPadIllustration: true
        ) {
            EmailCodeView(model: model, emailButtonTitle: "Send code")
            DeleteAccountButton()
                .disabled(isSigningOut)
            Button("Sign out", action: onSignOut)
                .frame(minHeight: 44)
                .disabled(isSigningOut)
        }
    }
}
