import AuthenticationServices
import UIKit

/// The window sign-in sheets (web authentication, passkeys) present from.
@MainActor
enum PresentationAnchor {
    /// The key window of the foreground-active scene, else that scene's first window, else the first
    /// window of any connected scene. An empty anchor only when the app has no window at all.
    static func current() -> ASPresentationAnchor {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let active = scenes.first(where: { $0.activationState == .foregroundActive })
        return active?.windows.first(where: \.isKeyWindow)
            ?? active?.windows.first
            ?? scenes.lazy.compactMap(\.windows.first).first
            ?? ASPresentationAnchor()
    }
}
