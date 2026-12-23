import SwiftUI

/// The first calendar belongs to the signed-in member, even in a shared home.
struct EvCalendarEmptyStateCard: View {
    let onAdd: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Help Smart Shift estimate the charge you’ll need for trips.")
                .font(.subheadline)
            Button(action: onAdd) {
                Text("Add Your Calendar")
                    .fixedSize(horizontal: false, vertical: true)
            }
            .emphasisProminentButton()
            .controlSize(.large)
        }
        .padding(.vertical, 6)
    }
}
