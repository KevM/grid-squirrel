import PWUsageCore
import SwiftUI

extension EvCalendarColor {
    var tint: Color {
        switch self {
        case .gray: .gray
        case .pink: .pink
        case .brown: .brown
        case .gold: Color(red: 0.74, green: 0.61, blue: 0.05)
        }
    }
}

extension EnvironmentValues {
    @Entry var tripCalendars: [EvCalendarSubscription] = []
}

/// Both the compact trip cards and the full trip list use the owner’s calendar label for VoiceOver.
struct EvCalendarMarker: View {
    @Environment(\.tripCalendars) private var calendars
    let subscriptionID: String?

    var body: some View {
        if let calendar = calendars.first(where: { $0.id == subscriptionID }) {
            Image(systemName: "circle.fill")
                .font(.caption2)
                .foregroundStyle(EvCalendarColor(calendar).tint)
                .accessibilityLabel("Calendar, \(EvCalendarSettingsView.displayName(calendar))")
        }
    }
}

/// A system picker menu tints every symbol with the app accent. Draw the choices directly in the form.
struct EvCalendarSwatches: View {
    @Binding var selection: EvCalendarColor

    var body: some View {
        HStack(spacing: 0) {
            ForEach(EvCalendarColor.allCases, id: \.self) { color in
                Button {
                    selection = color
                } label: {
                    Circle()
                        .fill(color.tint)
                        .frame(width: 24, height: 24)
                        .padding(4)
                        .overlay {
                            if selection == color {
                                Circle().stroke(.primary, lineWidth: 2)
                            }
                        }
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(color.rawValue.capitalized)
                .accessibilityAddTraits(selection == color ? .isSelected : [])
            }
        }
    }
}
