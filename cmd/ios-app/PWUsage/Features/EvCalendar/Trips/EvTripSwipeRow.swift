import PWUsageCore
import SwiftUI

/// What a person can do to a trip. Shown the same three ways: swipes, the long-press menu and the visible
/// actions button, so no action rests on a swipe alone.
struct EvTripRowActionsModifier: ViewModifier {
    let trip: EvTripForecast
    let previousTripTitle: String?
    let onToggleExcluded: () -> Void
    let onToggleCombined: () -> Void
    let onIgnorePlace: () -> Void

    func body(content: Content) -> some View {
        content
            .swipeActions(edge: .trailing, allowsFullSwipe: true) { trailingActions }
            .swipeActions(edge: .leading, allowsFullSwipe: true) { leadingActions }
            .contextMenu { items }
    }

    private var items: some View {
        EvTripActionItems(
            trip: trip, previousTripTitle: previousTripTitle, onToggleExcluded: onToggleExcluded,
            onToggleCombined: onToggleCombined, onIgnorePlace: onIgnorePlace)
    }

    @ViewBuilder
    private var trailingActions: some View {
        Button(action: onToggleExcluded) {
            Label(trip.excluded ? "Include" : "Exclude", systemImage: trip.excluded ? "eye" : "eye.slash")
        }
        .tint(trip.excluded ? .green : .orange)
        if !trip.excluded {
            Button(role: .destructive, action: onIgnorePlace) {
                Label("Ignore", systemImage: "mappin.slash")
            }
        }
    }

    @ViewBuilder
    private var leadingActions: some View {
        if previousTripTitle != nil {
            Button(action: onToggleCombined) {
                Label(
                    trip.chainedFromPrevious ? "Separate" : "Combine",
                    systemImage: trip.chainedFromPrevious ? "arrow.triangle.branch" : "arrow.triangle.merge"
                )
            }
            .tint(trip.chainedFromPrevious ? .orange : .accentColor)
        }
    }
}

/// The buttons for one trip, with words.
struct EvTripActionItems: View {
    let trip: EvTripForecast
    let previousTripTitle: String?
    let onToggleExcluded: () -> Void
    let onToggleCombined: () -> Void
    let onIgnorePlace: () -> Void

    var body: some View {
        if let previousTripTitle {
            Button(
                trip.chainedFromPrevious ? "Separate into own trip" : "Combine with \(previousTripTitle)",
                systemImage: trip.chainedFromPrevious ? "arrow.triangle.branch" : "arrow.triangle.merge",
                action: onToggleCombined
            )
        }
        Button(
            trip.excluded ? "Include trip" : "Exclude trip",
            systemImage: trip.excluded ? "eye" : "eye.slash",
            action: onToggleExcluded
        )
        if !trip.excluded {
            Button("Ignore place", systemImage: "mappin.slash", role: .destructive, action: onIgnorePlace)
        }
    }
}

/// A button with the trip's actions in a menu, at least 44 pt, for the person who doesn't swipe.
struct EvTripActionMenu: View {
    let trip: EvTripForecast
    let previousTripTitle: String?
    let onToggleExcluded: () -> Void
    let onToggleCombined: () -> Void
    let onIgnorePlace: () -> Void

    var body: some View {
        Menu {
            EvTripActionItems(
                trip: trip, previousTripTitle: previousTripTitle, onToggleExcluded: onToggleExcluded,
                onToggleCombined: onToggleCombined, onIgnorePlace: onIgnorePlace)
        } label: {
            Image(systemName: "ellipsis.circle")
                .font(.title3)
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
        }
        .accessibilityLabel("Actions for \(trip.displayTitle)")
    }
}

struct EvTripRouteConnector: View {
    let isFirst: Bool
    let isLast: Bool

    var body: some View {
        VStack(spacing: 0) {
            Rectangle()
                .fill(isFirst ? Color.clear : Color.accentColor.opacity(0.4))
                .frame(width: 2, height: 10)
            Circle()
                .fill(Color.accentColor)
                .frame(width: 8, height: 8)
            Rectangle()
                .fill(isLast ? Color.clear : Color.accentColor.opacity(0.4))
                .frame(width: 2, height: 10)
        }
        .frame(width: 10)
    }
}
