import SwiftUI

/// The accounts sign-in screen: email and code, with a passkey shortcut when the server offers one.
struct AccountSignInView: View {
    @StateObject private var model: EmailCodeModel
    let passkeysAvailable: Bool
    let onPasskey: () -> Void

    init(model: @autoclosure @escaping () -> EmailCodeModel, passkeysAvailable: Bool, onPasskey: @escaping () -> Void) {
        _model = StateObject(wrappedValue: model())
        self.passkeysAvailable = passkeysAvailable
        self.onPasskey = onPasskey
    }

    var body: some View {
        AccountGateScaffold(title: "Sign in", subtitle: nil) {
            EmailCodeView(model: model, emailButtonTitle: "Continue with email")
            if passkeysAvailable, model.step == .enterEmail {
                Button("Sign in with a passkey", action: onPasskey)
                    .frame(minHeight: 44)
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
