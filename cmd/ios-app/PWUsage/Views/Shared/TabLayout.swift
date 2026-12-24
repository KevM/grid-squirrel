import SwiftUI

enum TabLayout: Equatable {
    case compact, regular, wide

    init(width: CGFloat, regular: Bool, accessibility: Bool) {
        guard regular, !accessibility, width >= 700 else {
            self = .compact
            return
        }
        self = width >= 1200 ? .wide : .regular
    }

    var dashboardWidth: CGFloat {
        switch self {
        case .compact: 760
        case .regular: 1100
        case .wide: 1560
        }
    }
}

/// Measure inside the tab, after any app sidebar has taken its share.
struct AdaptiveTab<Content: View>: View {
    @Environment(\.tabBarPlacement) private var placement
    @Environment(\.horizontalSizeClass) private var sizeClass
    @Environment(\.dynamicTypeSize) private var typeSize
    @ViewBuilder let content: (TabLayout) -> Content

    var body: some View {
        GeometryReader { geometry in
            let layout = TabLayout(width: geometry.size.width, regular: sizeClass == .regular,
                                   accessibility: typeSize.isAccessibilitySize)
            content(layout)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                // The system animates its own sidebar. Don't crossfade the
                // outgoing columns over the new ones during that transition.
                .transaction(value: placement, Self.updateLayout)
                .transaction(value: layout, Self.updateLayout)
        }
    }

    private static func updateLayout(_ transaction: inout Transaction) {
        if ProcessInfo.processInfo.isiOSAppOnMac {
            transaction.animation = nil
            transaction.disablesAnimations = true
        }
    }
}
