import SwiftUI

/// Offer to save a passkey after an eligible email sign-in.
struct PasskeyOfferView: View {
    let isWorking: Bool
    let message: String?
    let onUse: () -> Void
    let onNotNow: () -> Void

    var body: some View {
        AccountGateScaffold(
            title: PasskeyOfferPresentation.title,
            subtitle: PasskeyOfferPresentation.subtitle,
            usesPadIllustration: true
        ) {
            VStack(spacing: 12) {
                if let message {
                    Text(message)
                        .font(.footnote)
                        .foregroundStyle(.red)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if message == nil {
                    Button(action: onUse) {
                        Text(PasskeyOfferPresentation.buttonTitle)
                    }
                    .buttonStyle(SignInButtonStyle())
                    .disabled(isWorking)
                    Button(PasskeyOfferPresentation.dismissTitle, action: onNotNow)
                        .frame(minHeight: 44)
                        .disabled(isWorking)
                } else {
                    Button(action: onNotNow) {
                        Text("Continue")
                    }
                    .buttonStyle(SignInButtonStyle())
                }
            }
        }
    }
}

enum PasskeyOfferPresentation {
    static let title = "Save a passkey?"
    static let subtitle = "Sign in faster without waiting for an email code."
    static let buttonTitle = "Save Passkey"
    static let dismissTitle = "Not Now"
}
