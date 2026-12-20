import SwiftUI

/// Opens the review step. Only the browser can confirm deletion.
struct DeleteAccountButton: View {
    @EnvironmentObject private var model: PWUsageAppModel
    @Environment(\.openURL) private var openURL

    var body: some View {
        Button {
            guard let url = AccountSettingsPresentation.deletionURL(isDemo: model.isDemo, apiOrigin: model.apiOrigin)
            else { return }
            model.awaitingDeletionCheck = true
            openURL(url)
        } label: {
            Label("Delete account", systemImage: "arrow.up.right")
                .frame(minHeight: 44)
        }
        .accessibilityHint("Opens the account deletion page in your browser for review")
        .accessibilityIdentifier("account.delete")
    }
}
