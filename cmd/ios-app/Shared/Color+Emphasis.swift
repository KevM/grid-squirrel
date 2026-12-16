import SwiftUI

extension Color {
    /// Cerulean: the app's one emphasis color, and its accent color. See the iOS guide.
    static let emphasis = Color("Emphasis")
    /// Text and symbols on an `emphasis` fill. White in light mode; dark mode's brighter fill needs a dark label.
    static let onEmphasis = Color("OnEmphasis")
}

extension View {
    /// The primary action style, with a label that stays readable on the emphasis fill in dark mode.
    func emphasisProminentButton() -> some View {
        modifier(EmphasisProminentButton())
    }
}

/// Disabled, the system swaps the emphasis fill for a gray one, so the dark-mode `onEmphasis` label
/// would vanish into it; a disabled button takes the secondary label instead.
private struct EmphasisProminentButton: ViewModifier {
    @Environment(\.isEnabled) private var isEnabled

    func body(content: Content) -> some View {
        content
            .buttonStyle(.borderedProminent)
            .tint(.emphasis)
            .foregroundStyle(isEnabled ? Color.onEmphasis : Color.secondary)
    }
}
