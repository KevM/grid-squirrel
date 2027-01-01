import Foundation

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
