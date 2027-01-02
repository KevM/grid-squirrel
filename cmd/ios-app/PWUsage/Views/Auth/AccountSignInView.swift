import SwiftUI

/// The accounts sign-in screen: email and code, with a passkey shortcut when the server offers one.
struct AccountSignInView: View {
    @StateObject private var model: EmailCodeModel
    @ObservedObject private var passkeys: PasskeyService
    let passkeysAvailable: Bool
    let canAutoPrompt: Bool
    @Environment(\.scenePhase) private var scenePhase
    let message: String?
    @Environment(\.demoMode) private var demoMode

    init(
        model: @autoclosure @escaping () -> EmailCodeModel,
        passkeys: PasskeyService,
        passkeysAvailable: Bool,
        canAutoPrompt: Bool,
        message: String? = nil
    ) {
        _model = StateObject(wrappedValue: model())
        self.passkeys = passkeys
        self.passkeysAvailable = passkeysAvailable
        self.canAutoPrompt = canAutoPrompt
        self.message = message
    }

    private var presentation: AccountSignInPresentation {
        AccountSignInPresentation(
            step: model.step, emailIsEmpty: model.email.isEmpty, emailWorking: model.isWorking,
            passkeyWorking: passkeys.isWorking, passkeysAvailable: passkeysAvailable)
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
                onTryDemo: presentation.canTryDemo ? demoMode?.start : nil,
                usesPadIllustration: true
            ) {
                if let displayedMessage = presentation.message(passkey: passkeys.message, notice: message) {
                    Text(displayedMessage)
                        .font(.footnote)
                        .foregroundStyle(passkeys.message != nil ? .red : .secondary)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                }
                EmailCodeView(model: model, emailButtonTitle: "Continue with email")
                    .disabled(passkeys.isWorking)
                if presentation.showsPasskey {
                    Button { Task { await passkeys.signInTapped() } } label: {
                        Label("Sign in with a passkey", systemImage: "person.badge.key")
                            .font(.headline)
                    }
                    .frame(minHeight: 44)
                    .disabled(presentation.isBusy)
                }
            }
            // Wait for the foreground, but keep the task alive while the system sheet takes focus.
            .task(id: presentation.keepsPromptActive(allowed: canAutoPrompt, foreground: scenePhase == .active)) {
                guard presentation.canStartPrompt(
                    allowed: canAutoPrompt, foreground: scenePhase == .active) else { return }
                await passkeys.signInIfPreferred()
            }
        }
    }
}
