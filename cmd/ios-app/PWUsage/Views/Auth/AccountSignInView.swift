import SwiftUI

/// The accounts sign-in screen: email and code, with a passkey shortcut when the server offers one.
struct AccountSignInView: View {
    @StateObject private var model: EmailCodeModel
    @ObservedObject private var passkeys: PasskeyService
    let passkeysAvailable: Bool

    init(model: @autoclosure @escaping () -> EmailCodeModel, passkeys: PasskeyService, passkeysAvailable: Bool) {
        _model = StateObject(wrappedValue: model())
        self.passkeys = passkeys
        self.passkeysAvailable = passkeysAvailable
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
            AccountGateScaffold(title: "Sign in", subtitle: nil) {
                if let message = passkeys.message {
                    Text(message)
                        .font(.footnote)
                        .foregroundStyle(.red)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                }
                EmailCodeView(model: model, emailButtonTitle: "Continue with email")
                    .disabled(passkeys.isWorking)
                if passkeysAvailable, model.step == .enterEmail {
                    Button("Sign in with a passkey") { Task { await passkeys.signInTapped() } }
                        .frame(minHeight: 44)
                        .disabled(passkeys.isWorking || model.isWorking)
                }
            }
        }
    }
}

/// The shared frame for the account gate screens.
struct AccountGateScaffold<Content: View>: View {
    let title: String
    let subtitle: String?
    @ViewBuilder let content: Content

    var body: some View {
        ScrollView {
            VStack(spacing: 16) {
                Text(title)
                    .font(.largeTitle.weight(.bold))
                    .accessibilityAddTraits(.isHeader)
                if let subtitle {
                    Text(subtitle)
                        .font(.body)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                }
                content
            }
            .frame(maxWidth: 460)
            .padding(24)
            .frame(maxWidth: .infinity)
        }
        .scrollBounceBehavior(.basedOnSize)
        .background(SectionTheme.groupedBackground)
    }
}
