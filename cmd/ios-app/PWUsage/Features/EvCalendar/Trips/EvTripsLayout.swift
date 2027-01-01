import Foundation

/// Phones retain the page's width rule and draggable sheet. Other windows need enough
/// room for both the list and a useful map, even when their width class is regular.
enum EvTripsLayout: Equatable {
    case sheet
    case split
    case stacked

    init(size: CGSize, isPhone: Bool, isAccessibilitySize: Bool) {
        let fitsColumns = SmartShiftPageLayout.usesTwoColumns(
            width: size.width, isAccessibilitySize: isAccessibilitySize)
        if isPhone {
            self = fitsColumns ? .split : .sheet
        } else {
            self = fitsColumns && size.width >= 760 && size.width >= size.height ? .split : .stacked
        }
    }

    func panelSize(in size: CGSize, tripCount: Int, rowHeight: CGFloat, expanded: Bool) -> CGSize {
        if self == .split {
            return CGSize(width: min(380, size.width * 0.45), height: size.height)
        }
        // Reserve a navigation bar, a day header and up to three rows. Further days scroll.
        let compact = 170 + CGFloat(min(tripCount, 3)) * rowHeight
        let height = expanded ? size.height * 0.66 : min(compact, size.height * 0.48)
        return CGSize(width: size.width, height: height)
    }
}
