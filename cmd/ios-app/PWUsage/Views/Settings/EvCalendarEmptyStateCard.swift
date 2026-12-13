import SwiftUI

/// Shown on EV Calendars until a calendar is linked: what the feature does, and a way to start.
struct EvCalendarEmptyStateCard: View {
    let onAdd: () -> Void

    var body: some View {
        VStack(spacing: 12) {
            Image(systemName: "calendar.badge.plus")
                .font(.system(size: 40))
                .foregroundStyle(Color.emphasis)
                .accessibilityHidden(true)
            Text("Plan charging around your drives")
                .font(.headline)
                .multilineTextAlignment(.center)
            Text("Link a calendar and Smart Shift finds upcoming trips, works out the miles, "
                + "and makes sure the car is charged in time.")
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
            Button("Add Calendar", action: onAdd)
                .buttonStyle(.borderedProminent)
                .padding(.top, 4)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 16)
    }
}
