import SwiftUI

/// Only offered when the Home has no working live feed. Tesla is the first supported monitor.
struct LiveConnectionCard: View {
    @EnvironmentObject private var model: PWUsageAppModel

    var body: some View {
        StatusCard(fillAlignment: .center) {
            VStack(alignment: .leading, spacing: 12) {
                Label("Live updates paused", systemImage: "pause.circle")
                    .font(.headline)
                    .accessibilityAddTraits(.isHeader)
                Text("You can still browse saved readings. Reconnect Tesla to resume live updates.")
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                if let message = model.signInMessage {
                    Text(message).font(.subheadline)
                }
                ProminentActionButton(title: "Reconnect Tesla", busyTitle: "Connecting…", isBusy: model.isSigningIn) {
                    Task { await model.reconnectTesla() }
                }
                .controlSize(.large)
                .accessibilityIdentifier("home.reconnect")
            }
        }
    }
}
