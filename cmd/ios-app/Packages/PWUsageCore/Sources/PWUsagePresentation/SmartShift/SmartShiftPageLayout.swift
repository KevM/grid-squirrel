import Foundation

/// A short window needs one scroll surface under the navigation bar, even on a wide phone.
enum SmartShiftPageLayout {
    /// The content width, inside safe areas and any sidebar, at which the page becomes two columns.
    static let twoColumnMinimumWidth: Double = 640

    /// The scrolling column's coordinate space, for an owner that tracks where a block sits in it.
    static let scrollSpace = "smartShiftPageScroll"

    static func gaugeWidth(outlookColumn: CGFloat?, isAccessibilitySize: Bool) -> CGFloat {
        if isAccessibilitySize { return 30 }
        guard let outlookColumn else { return 54 }
        return min(84, max(54, (outlookColumn * 0.15).rounded()))
    }

    static func usesTwoColumns(width: Double, isAccessibilitySize: Bool, compactHeight: Bool = false) -> Bool {
        !compactHeight && !isAccessibilitySize && width >= twoColumnMinimumWidth
    }
}
