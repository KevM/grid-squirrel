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

    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        GeometryReader { proxy in
            ScrollView {
                VStack(spacing: 24) {
                    heading
                    Spacer(minLength: dynamicTypeSize.isAccessibilitySize ? 24 : 160)
                    actionPanel
                }
                .frame(maxWidth: 460)
                .padding(.horizontal, 20)
                .padding(.vertical, 24)
                .frame(maxWidth: .infinity, minHeight: proxy.size.height)
            }
            .scrollBounceBehavior(.basedOnSize)
            .scrollIndicators(.hidden)
        }
        .background { artwork }
    }

    /// The wordmark sits on open sky. At accessibility sizes it can grow over the
    /// squirrel, so it gets the same material as the panel.
    @ViewBuilder private var heading: some View {
        let content = VStack(spacing: 8) {
            Text(presentation.title)
                .font(.largeTitle.weight(.bold))
                .multilineTextAlignment(.center)
                .accessibilityAddTraits(.isHeader)
            Text(presentation.subtitle)
                .font(.title3.weight(.medium))
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
        }
        .foregroundStyle(.primary)
        .padding(.top, 24)
        if dynamicTypeSize.isAccessibilitySize {
            content
                .padding(.horizontal, 16)
                .padding(.bottom, 16)
                .frame(maxWidth: .infinity)
                .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 28, style: .continuous))
        } else {
            content
        }
    }

    /// The actions sit on a material panel so they read over the city in both
    /// appearances, whatever the screen's shape crops the artwork to.
    private var actionPanel: some View {
        VStack(spacing: 16) {
            if let message {
                errorCard(message)
            }
            signInButton
            consentNote
            if let onTryDemo, !isWorking {
                tryDemoButton(onTryDemo)
            }
            legalLinks
            trustNote
        }
        .padding(20)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 28, style: .continuous))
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
                        .tint(buttonForeground)
                }
                Text(isWorking ? workingTitle : presentation.buttonTitle)
                    .font(.headline)
            }
            .frame(maxWidth: .infinity, minHeight: 54)
            .foregroundStyle(buttonForeground)
            .background(buttonBackground, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            .contentShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
        }
        .buttonStyle(SignInButtonStyle())
        .shadow(color: buttonBackground.opacity(0.18), radius: 12, y: 6)
        .disabled(isWorking)
        .hoverEffect()
        .accessibilityHint("Opens the \(Brand.name) secure sign-in page")
    }

    private func tryDemoButton(_ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text("Try the demo")
                .font(.headline)
                .frame(maxWidth: .infinity, minHeight: 44)
                .contentShape(Rectangle())
        }
        .foregroundStyle(accent)
        .hoverEffect()
        .accessibilityHint("Shows the app with a sample home. No account needed.")
    }

    private var legalLinks: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) {
                privacyLink
                Text("·")
                    .foregroundStyle(.tertiary)
                    .accessibilityHidden(true)
                supportLink
            }
            VStack(spacing: 4) {
                privacyLink
                supportLink
            }
        }
        .font(.footnote)
    }

    private var privacyLink: some View {
        Link(destination: AppConfiguration.defaultAPIOrigin.appendingPathComponent("privacy")) {
            Text("Privacy Policy")
                .padding(.horizontal, 10)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
        }
    }

    private var supportLink: some View {
        Link(destination: AppConfiguration.defaultAPIOrigin.appendingPathComponent("support")) {
            Text("Support")
                .padding(.horizontal, 10)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
        }
    }

    private var trustNote: some View {
        Text("Your Tesla password stays with Tesla. This app uses a secure sign-in session.")
            .font(.footnote)
            .foregroundStyle(.secondary)
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
    }

    /// Horizon in light mode, Voltage in dark (one imageset with both appearances).
    /// The artwork is pinned to the top and lifted so the squirrel sits between the
    /// wordmark and the panel; the ground color fills below it. A wash of the sky's
    /// top color keeps the wordmark off the squirrel when a wide screen crops it.
    private var artwork: some View {
        GeometryReader { proxy in
            Image("BrandSky")
                .resizable()
                .scaledToFill()
                .frame(width: proxy.size.width, height: proxy.size.height, alignment: .top)
                .offset(y: -Self.artworkLift(in: proxy.size))
        }
        .background {
            VStack(spacing: 0) {
                skyTop
                ground
            }
        }
        .overlay {
            LinearGradient(stops: [.init(color: skyTop, location: 0),
                                   .init(color: skyTop.opacity(0), location: 0.3)],
                           startPoint: .top, endPoint: .bottom)
        }
        .clipped()
        .ignoresSafeArea()
        .accessibilityHidden(true)
    }

    /// How far to raise the artwork so the top of the sun, 40% down the
    /// portrait artwork (696 × 1512), lands 22% down the screen.
    private static func artworkLift(in size: CGSize) -> CGFloat {
        let artworkHeight = max(size.height, size.width * 1512 / 696)
        return max(0, artworkHeight * 0.40 - size.height * 0.22)
    }

    /// The artwork's own top and bottom colors (#92D9FF / #151E49 Horizon,
    /// #090F33 / #101938 Voltage).
    private var skyTop: Color {
        colorScheme == .dark
            ? Color(red: 0.035, green: 0.059, blue: 0.2)
            : Color(red: 0.573, green: 0.851, blue: 1.0)
    }

    private var ground: Color {
        colorScheme == .dark
            ? Color(red: 0.063, green: 0.098, blue: 0.22)
            : Color(red: 0.082, green: 0.118, blue: 0.286)
    }

    private var accent: Color {
        colorScheme == .dark
            ? Color(red: 0.47, green: 0.90, blue: 0.65)
            : Color(red: 0.05, green: 0.38, blue: 0.22)
    }

    private var buttonBackground: Color {
        colorScheme == .dark
            ? accent
            : Color(red: 0.03, green: 0.32, blue: 0.18)
    }

    private var buttonForeground: Color {
        colorScheme == .dark
            ? Color(red: 0.02, green: 0.15, blue: 0.08)
            : .white
    }
}

private struct SignInButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .opacity(configuration.isPressed ? 0.88 : 1)
            .scaleEffect(configuration.isPressed ? 0.99 : 1)
            .animation(.easeOut(duration: 0.15), value: configuration.isPressed)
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
