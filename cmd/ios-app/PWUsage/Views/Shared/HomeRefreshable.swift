import SwiftUI

extension EnvironmentValues {
    @Entry var verifyHomeRefresh: (@MainActor @Sendable () async -> Bool)?
}

private struct HomeRefreshModifier: ViewModifier {
    @Environment(\.verifyHomeRefresh) private var verify
    let action: @MainActor @Sendable () async -> Void

    func body(content: Content) -> some View {
        content.refreshable {
            if let verify, !(await verify()) { return }
            await action()
        }
    }
}

extension View {
    func homeRefreshable(_ action: @escaping @MainActor @Sendable () async -> Void) -> some View {
        modifier(HomeRefreshModifier(action: action))
    }
}
