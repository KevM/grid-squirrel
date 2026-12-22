import LocalAuthentication
import SwiftUI

/// The one-time offer to save a passkey right after the first email sign-in.
struct PasskeyOfferView: View {
    let isWorking: Bool
    let message: String?
    let onUse: () -> Void
    let onNotNow: () -> Void

    @State private var offer = PasskeyOfferPresentation(biometry: .none)

    var body: some View {
        AccountGateScaffold(
            title: offer.title,
            subtitle: "Save a passkey to sign in faster.",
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
                        Text(offer.buttonTitle)
                    }
                    .buttonStyle(SignInButtonStyle())
                    .disabled(isWorking)
                    Button("Not now", action: onNotNow)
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
        .onAppear {
            let context = LAContext()
            let available = context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
            offer = PasskeyOfferPresentation(biometry: available ? context.biometryType : .none)
        }
    }
}

struct PasskeyOfferPresentation {
    let title: String
    let buttonTitle: String

    init(biometry: LABiometryType) {
        switch biometry {
        case .touchID:
            title = "Use Touch ID next time?"
            buttonTitle = "Use Touch ID"
        case .faceID:
            title = "Use Face ID next time?"
            buttonTitle = "Use Face ID"
        default:
            title = "Use a passkey next time?"
            buttonTitle = "Save a passkey"
        }
    }
}
