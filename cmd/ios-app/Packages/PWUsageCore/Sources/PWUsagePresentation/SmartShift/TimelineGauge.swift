import Foundation

enum TimelineGauge {
    enum Tone {
        case low, near, normal

        var warning: String {
            switch self {
            case .low: "Below minimum"
            case .near: "Near minimum"
            case .normal: ""
            }
        }
    }

    struct Change {
        let points: Int

        init(before: Double, after: Double) {
            points = Int((after - before).rounded())
        }

        var symbol: String {
            if points == 0 { return "equal" }
            return points > 0 ? "arrow.up" : "arrow.down"
        }

        var spoken: String {
            guard points != 0 else { return "No change" }
            let direction = points > 0 ? "Up" : "Down"
            return "\(direction) \(abs(points)) percent"
        }
    }

    static func tone(_ level: Double, floor: Double) -> Tone {
        level < floor ? .low : level <= floor + 5 ? .near : .normal
    }

    static func position(_ level: Double, width: CGFloat) -> CGFloat {
        5 + max(0, width - 10) * min(100, max(0, level)) / 100
    }
}
