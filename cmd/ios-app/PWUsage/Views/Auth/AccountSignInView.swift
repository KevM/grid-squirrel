import SwiftUI

/// The accounts sign-in screen: email and code, with a passkey shortcut when the server offers one.
struct AccountSignInView: View {
    @StateObject private var model: EmailCodeModel
    @ObservedObject private var passkeys: PasskeyService
    let passkeysAvailable: Bool
    let message: String?
    @Environment(\.demoMode) private var demoMode

    init(
        model: @autoclosure @escaping () -> EmailCodeModel,
        passkeys: PasskeyService,
        passkeysAvailable: Bool,
        message: String? = nil
    ) {
        _model = StateObject(wrappedValue: model())
        self.passkeys = passkeys
        self.passkeysAvailable = passkeysAvailable
        self.message = message
    }

    var body: some View {
        if passkeys.isOffering {
            PasskeyOfferView(
                isWorking: passkeys.isWorking,
                message: passkeys.registrationFailed ? passkeys.message : nil,
                onUse: { Task { await passkeys.acceptOffer() } },
                onNotNow: passkeys.declineOffer
            )
            .onDisappear { passkeys.abandonOffer() }
        } else {
            AccountGateScaffold(
                title: Brand.name,
                subtitle: Brand.tagline,
                onTryDemo: model.step == .enterEmail && !model.isWorking && !passkeys.isWorking ? demoMode?.start : nil,
                usesPadIllustration: true
            ) {
                if let displayedMessage = passkeys.message ?? (model.step == .enterEmail ? message : nil) {
                    Text(displayedMessage)
                        .font(.footnote)
                        .foregroundStyle(passkeys.message != nil ? .red : .secondary)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                }
                EmailCodeView(model: model, emailButtonTitle: "Continue with email")
                    .disabled(passkeys.isWorking)
                if passkeysAvailable, model.step == .enterEmail {
                    Button { Task { await passkeys.signInTapped() } } label: {
                        Label("Sign in with a passkey", systemImage: "person.badge.key")
                            .font(.headline)
                    }
                    .frame(minHeight: 44)
                    .disabled(passkeys.isWorking || model.isWorking)
                }
            }
        }
    }
}
