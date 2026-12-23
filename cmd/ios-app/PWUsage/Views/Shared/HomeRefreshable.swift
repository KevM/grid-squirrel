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

struct HomeRetryScreen: View {
    let symbol: String
    let title: String
    let message: String
    let actionTitle: String
    let retry: @MainActor () async -> Void
    @Environment(\.verifyHomeRefresh) private var verify
    @State private var isRetrying = false

    var body: some View {
        EmptyStateScreen(
            symbol: symbol, title: title, message: message, actionTitle: actionTitle, isBusy: isRetrying
        ) {
            guard !isRetrying else { return }
            isRetrying = true
            Task {
                defer { isRetrying = false }
                if let verify, !(await verify()) { return }
                await retry()
            }
        }
    }
}
