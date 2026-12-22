import SwiftUI

/// Opens the review step. Only the browser can confirm deletion.
struct DeleteAccountButton: View {
    @EnvironmentObject private var model: PWUsageAppModel
    @Environment(\.openURL) private var openURL

    @State private var reviewingDeletion = false

    var body: some View {
        Button(role: .destructive) {
            reviewingDeletion = true
        } label: {
            Label("Delete account…", systemImage: "trash")
                .frame(minHeight: 44)
        }
        .accessibilityIdentifier("account.delete")
        .accessibilityHint("Asks before opening the account deletion page in your browser")
        .confirmationDialog("Review account deletion?", isPresented: $reviewingDeletion, titleVisibility: .visible) {
            Button("Continue in browser") {
                guard let url = AccountSettingsPresentation.deletionURL(
                    isDemo: model.isDemo, apiOrigin: model.apiOrigin
                )
                else { return }
                model.awaitingDeletionCheck = true
                openURL(url)
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Check which account is signed in to your browser. Nothing is deleted until you confirm there.")
        }
    }
}
