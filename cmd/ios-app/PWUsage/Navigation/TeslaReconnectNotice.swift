import SwiftUI

/// A provider failure leaves the tabs available to authorized Home members.
struct TeslaReconnectNotice: View {
    @ObservedObject var model: PWUsageAppModel

    var body: some View {
        VStack(spacing: 4) {
            Text("Tesla needs attention. You can still browse saved readings.")
                .font(.subheadline)
            if let message = model.signInMessage {
                Text(message).font(.caption)
            }
            Button(model.isSigningIn ? "Connecting…" : "Reconnect Tesla") {
                Task { await model.reconnectTesla() }
            }
            .disabled(model.isSigningIn)
            .buttonStyle(.bordered)
        }
        .multilineTextAlignment(.center)
        .padding(8)
        .frame(maxWidth: .infinity)
        .background(.regularMaterial)
    }
}
