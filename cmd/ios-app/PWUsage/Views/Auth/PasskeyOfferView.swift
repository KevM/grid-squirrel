import SwiftUI

/// The one-time offer to save a passkey right after the first email sign-in.
struct PasskeyOfferView: View {
    let isWorking: Bool
    let onUse: () -> Void
    let onNotNow: () -> Void

    var body: some View {
        AccountGateScaffold(
            title: "Use Face ID next time?",
            subtitle: "Sign in faster with a passkey saved on this iPhone."
        ) {
            VStack(spacing: 12) {
                Button(action: onUse) {
                    Text("Use Face ID").font(.headline).frame(maxWidth: .infinity, minHeight: 44)
                }
                .emphasisProminentButton()
                .disabled(isWorking)
                Button("Not now", action: onNotNow)
                    .frame(minHeight: 44)
                    .disabled(isWorking)
            }
        }
    }
}
