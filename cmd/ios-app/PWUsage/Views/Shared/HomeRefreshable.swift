import SwiftUI

/// Rechecks access to the home on screen before a refresh. Comparable, so app updates do not
/// repeatedly invalidate the screens that read it. A replaced model, dashboard or home is a new check.
struct HomeRefreshCheck: Equatable {
    private weak var model: PWUsageAppModel?
    private weak var coordinator: DashboardCoordinator?
    private let siteID: String

    init(model: PWUsageAppModel, coordinator: DashboardCoordinator, siteID: String) {
        self.model = model
        self.coordinator = coordinator
        self.siteID = siteID
    }

    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.model === rhs.model && lhs.coordinator === rhs.coordinator && lhs.siteID == rhs.siteID
    }

    @MainActor
    func callAsFunction() async -> Bool {
        guard let model, let coordinator, model.coordinator === coordinator,
              model.selectedSiteID == siteID else { return false }
        return await model.verifyRefreshAccess()
    }
}

extension EnvironmentValues {
    @Entry var verifyHomeRefresh: HomeRefreshCheck?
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
