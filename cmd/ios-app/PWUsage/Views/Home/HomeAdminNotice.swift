import SwiftUI

struct HomeAdminNotice: View {
    let siteName: String
    @AppStorage private var dismissed: Bool

    init(siteName: String, key: String) {
        self.siteName = siteName
        _dismissed = AppStorage(wrappedValue: false, "home-admin-assigned-" + key)
    }

    var body: some View {
        if !dismissed {
            VStack(alignment: .leading, spacing: 8) {
                Text("You’re the home admin for \(siteName).")
                    .font(.headline)
                    .accessibilityAddTraits(.isHeader)
                Text("No action needed. Your Powerwall controls haven’t changed.")
                    .font(.subheadline)
                Button("Dismiss") { dismissed = true }
                    .buttonStyle(.bordered)
                    .accessibilityLabel("Dismiss home admin notice")
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding()
            .background(.thinMaterial, in: RoundedRectangle(cornerRadius: 16))
        }
    }
}
