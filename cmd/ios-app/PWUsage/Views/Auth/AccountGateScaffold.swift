import SwiftUI

/// Shared branding, action panel and footer for both sign-in flows.
struct AccountGateScaffold<Actions: View>: View {
    let title: String
    let subtitle: String
    var onTryDemo: (() -> Void)?
    var usesPadIllustration = false
    @ViewBuilder let actions: Actions

    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    @Environment(\.verticalSizeClass) private var verticalSizeClass

    private var landscapePhone: Bool {
        UIDevice.current.userInterfaceIdiom == .phone && verticalSizeClass == .compact
    }

    private var showsIllustration: Bool {
        landscapePhone || (usesPadIllustration && UIDevice.current.userInterfaceIdiom == .pad)
    }

    var body: some View {
        GeometryReader { proxy in
            ScrollView {
                form(in: proxy.size)
                    .padding(.horizontal, 20)
                    .padding(.vertical, landscapePhone ? 12 : 24)
                    .frame(maxWidth: .infinity, minHeight: proxy.size.height)
            }
            .scrollBounceBehavior(.basedOnSize)
            .scrollIndicators(.hidden)
        }
        .background {
            if showsIllustration {
                LinearGradient(colors: [skyTop, skyBottom], startPoint: .top, endPoint: .bottom)
                    .ignoresSafeArea()
            } else {
                artwork
            }
        }
    }

    /// Keep the field mounted when rotation moves Frankie above or beside the form.
    private func form(in size: CGSize) -> some View {
        let wide = landscapePhone || (showsIllustration && size.width >= 968)
        let layout = wide
            ? AnyLayout(HStackLayout(spacing: landscapePhone ? 20 : 48))
            : AnyLayout(VStackLayout(spacing: showsIllustration ? 32 : 24))
        return layout {
            if showsIllustration {
                illustratedHeading(in: size, wide: wide)
                    .frame(maxWidth: landscapePhone ? size.width * 0.40 : 420)
            } else {
                heading
                Spacer(minLength: dynamicTypeSize.isAccessibilitySize ? 24 : 160)
            }
            actionPanel
                .frame(maxWidth: 460)
        }
        .frame(maxWidth: showsIllustration ? .infinity : 460)
    }

    private func illustratedHeading(in size: CGSize, wide: Bool) -> some View {
        let markSize = landscapePhone
            ? min(180, size.height * 0.45)
            : wide ? min(360, max(144, size.height - 380)) : min(280, size.height * 0.24)
        return VStack(spacing: landscapePhone ? 12 : 24) {
            if wide { heading }
            Image("BrandMark")
                .resizable()
                .scaledToFit()
                .frame(maxWidth: markSize, maxHeight: markSize)
                .accessibilityHidden(true)
            if !wide { heading }
        }
    }

    /// The wordmark sits on open sky. At accessibility sizes it can grow over the
    /// squirrel, so it gets the same material as the panel.
    @ViewBuilder private var heading: some View {
        let content = VStack(spacing: 8) {
            Text(title)
                .font(.largeTitle.weight(.bold))
                .multilineTextAlignment(.center)
                .accessibilityAddTraits(.isHeader)
            Text(subtitle)
                .font(.title3.weight(.medium))
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
        }
        .foregroundStyle(.primary)
        .padding(.top, showsIllustration ? 0 : 24)
        if dynamicTypeSize.isAccessibilitySize, !showsIllustration {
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
    /// appearances, whatever the screen's shape crops the artwork to. It stays
    /// compact so the button sits within thumb reach.
    private var actionPanel: some View {
        VStack(spacing: 12) {
            actions
            footerLinks
        }
        .padding(.horizontal, 16)
        .padding(.top, 16)
        .padding(.bottom, 4)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 28, style: .continuous))
    }

    private func tryDemoButton(_ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text("Try the demo")
                .fontWeight(.semibold)
                .padding(.horizontal, 10)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
        }
        .foregroundStyle(accent)
        .hoverEffect()
        .accessibilityHint("Shows the app with a sample home. No account needed.")
    }

    /// Privacy, the demo and Support on one line; stacked when the text is too large to fit.
    private var footerLinks: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 0) {
                privacyLink
                Spacer(minLength: 4)
                demoButtonIfOffered
                Spacer(minLength: 4)
                supportLink
            }
            VStack(spacing: 0) {
                demoButtonIfOffered
                privacyLink
                supportLink
            }
        }
        .font(.footnote)
    }

    @ViewBuilder private var demoButtonIfOffered: some View {
        if let onTryDemo {
            tryDemoButton(onTryDemo)
        }
    }

    private var privacyLink: some View {
        Link(destination: AppConfiguration.defaultAPIOrigin.appendingPathComponent("privacy")) {
            Text("Privacy")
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

    private var skyBottom: Color {
        colorScheme == .dark
            ? Color(red: 0.25, green: 0.13, blue: 0.40)
            : Color(red: 0.91, green: 0.85, blue: 1)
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
}

struct SignInButtonStyle: ButtonStyle {
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.isEnabled) private var isEnabled

    private var buttonBackground: Color {
        if !isEnabled { return Color.primary.opacity(0.10) }
        return colorScheme == .dark
            ? Color(red: 0.47, green: 0.90, blue: 0.65)
            : Color(red: 0.03, green: 0.32, blue: 0.18)
    }

    private var buttonForeground: Color {
        if !isEnabled { return Color.primary.opacity(0.75) }
        return colorScheme == .dark
            ? Color(red: 0.02, green: 0.15, blue: 0.08)
            : .white
    }

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.headline)
            .frame(maxWidth: .infinity, minHeight: 54)
            .foregroundStyle(buttonForeground)
            .tint(buttonForeground)
            .background(buttonBackground, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            .contentShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
            .shadow(color: buttonBackground.opacity(0.18), radius: 12, y: 6)
            .opacity(configuration.isPressed ? 0.88 : 1)
            .scaleEffect(configuration.isPressed ? 0.99 : 1)
            .animation(.easeOut(duration: 0.15), value: configuration.isPressed)
    }
}
