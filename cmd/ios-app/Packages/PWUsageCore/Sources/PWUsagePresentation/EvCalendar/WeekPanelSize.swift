import Foundation

enum WeekPanelSize: CaseIterable {
    case compact, card, details

    var increased: Self { self == .compact ? .card : .details }
    var decreased: Self { self == .details ? .card : .compact }
    var tapped: Self { self == .details ? .card : .details }

    func height(available: CGFloat, accessible: Bool) -> CGFloat {
        let card = min(available * 0.76, accessible ? 370 : 304)
        switch self {
        case .compact: return min(card * 0.8, accessible ? 178 : 144)
        case .card: return card
        case .details: return min(available, card + (accessible ? 240 : 182))
        }
    }

    func snap(translation: CGFloat, available: CGFloat, accessible: Bool) -> Self {
        let target = height(available: available, accessible: accessible) - translation
        return Self.allCases.min {
            abs($0.height(available: available, accessible: accessible) - target)
                < abs($1.height(available: available, accessible: accessible) - target)
        } ?? self
    }
}
