import SwiftUI

struct SignInView: View {
    let isWorking: Bool
    var workingTitle: String = "Connecting…"
    let message: String?
    let onSignIn: () -> Void
    var presentation: SignInPresentation = .signIn
    /// Offered only on the signed-out screen, for anyone without a Tesla
    /// account to look around (App Review among them).
    var onTryDemo: (() -> Void)?

    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        AccountGateScaffold(
            title: presentation.title,
            subtitle: presentation.subtitle,
            onTryDemo: isWorking ? nil : onTryDemo
        ) {
            if let message { errorCard(message) }
            signInButton
            consentNote
        }
    }

    private var consentNote: some View {
        Text(presentation.consentNote)
            .font(.footnote)
            .foregroundStyle(.secondary)
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
    }

    private func errorCard(_ message: String) -> some View {
        Group {
            if dynamicTypeSize.isAccessibilitySize {
                VStack(alignment: .leading, spacing: 8) {
                    errorIcon
                    errorText(message)
                }
            } else {
                HStack(alignment: .top, spacing: 10) {
                    errorIcon
                    errorText(message)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(12)
        .background(Color.red.opacity(0.10), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(Color.red.opacity(0.20), lineWidth: 1)
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.updatesFrequently)
    }

    private var errorIcon: some View {
        Image(systemName: "exclamationmark.circle.fill")
            .foregroundStyle(.red)
            .accessibilityHidden(true)
    }

    private func errorText(_ message: String) -> some View {
        Text(message)
            .font(.footnote)
            .foregroundStyle(.primary)
            .multilineTextAlignment(.leading)
            .fixedSize(horizontal: false, vertical: true)
    }

    private var signInButton: some View {
        Button(action: onSignIn) {
            HStack(spacing: 10) {
                if isWorking {
                    ProgressView()
                        .controlSize(.small)
                }
                Text(isWorking ? workingTitle : presentation.buttonTitle)
                    .font(.headline)
            }
        }
        .buttonStyle(SignInButtonStyle())
        .disabled(isWorking)
        .hoverEffect()
        .accessibilityHint("Opens the \(Brand.name) secure sign-in page")
    }
}

#Preview("Sign in") {
    SignInView(isWorking: false, message: nil, onSignIn: {})
}

#Preview("Sign in · Connecting") {
    SignInView(isWorking: true, message: nil, onSignIn: {})
}

#Preview("Sign in · Signing out") {
    SignInView(isWorking: true, workingTitle: "Signing out…", message: nil, onSignIn: {})
}

#Preview("Sign in · Error") {
    SignInView(
        isWorking: false,
        message: "Your session expired. Sign in to continue.",
        onSignIn: {}
    )
}

#Preview("Sign in · Demo offered") {
    SignInView(isWorking: false, message: nil, onSignIn: {}, onTryDemo: {})
}

#Preview("Sign in · Dark") {
    SignInView(isWorking: false, message: nil, onSignIn: {})
        .preferredColorScheme(.dark)
}

#Preview("Sign in · Accessibility") {
    SignInView(
        isWorking: false,
        message: "Your session expired. Sign in to continue.",
        onSignIn: {}
    )
    .environment(\.dynamicTypeSize, .accessibility3)
}

#Preview("Sign in · Small screen") {
    SignInView(
        isWorking: false,
        message: "Your session expired. Sign in to continue.",
        onSignIn: {}
    )
    .frame(width: 320, height: 568)
}

#Preview("Sign in · Reconnect") {
    SignInView(isWorking: false, message: nil, onSignIn: {}, presentation: .reconnect)
}
