import SwiftUI

/// Shown after sign-in while no Tesla account is connected, or when Tesla access was lost.
struct ConnectTeslaView: View {
    let isReconnect: Bool
    let isWorking: Bool
    let message: String?
    let onConnect: () -> Void
    let onSignOut: () -> Void

    var title: String { isReconnect ? "Reconnect Tesla" : "Connect Tesla" }

    var body: some View {
        AccountGateScaffold(
            title: title,
            subtitle: isReconnect
                ? "\(Brand.name) lost access to your Tesla account. Reconnect to continue."
                : "\(Brand.name) reads your Powerwall data from Tesla."
        ) {
            if let message {
                Text(message)
                    .font(.footnote)
                    .foregroundStyle(.red)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Button(action: onConnect) {
                Text(isWorking ? "Connecting…" : title)
            }
            .buttonStyle(SignInButtonStyle())
            .disabled(isWorking)
            DeleteAccountButton()
                .disabled(isWorking)
            Button("Sign out", action: onSignOut)
                .frame(minHeight: 44)
                .disabled(isWorking)
        }
    }
}
