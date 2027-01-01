import Foundation

/// The chart locks onto one interaction until lift. Only the empty canvas
/// uses the simpler directional check because there is no series to scrub.
public struct DayChartDrag: Sendable {
    public enum Mode: Equatable, Sendable {
        case undecided
        case scrubbing
        case swipingDay
        case panning
    }

    private var startedAt: Date?
    public private(set) var mode: Mode = .undecided

    public init() {}

    public mutating func update(horizontal: Double, vertical: Double, at time: Date, zoomed: Bool) {
        guard mode == .undecided else { return }
        let start = startedAt ?? time
        startedAt = start
        if zoomed {
            if abs(horizontal) > 6 { mode = .panning }
            return
        }
        let elapsed = max(0.01, time.timeIntervalSince(start))
        let distance = hypot(horizontal, vertical)
        if distance >= 14 {
            let quick = distance / elapsed > 320
            mode = quick && abs(horizontal) > abs(vertical) * 1.4 ? .swipingDay : .scrubbing
        } else if elapsed >= 0.08 {
            mode = .scrubbing
        }
    }

    public mutating func finish() -> Mode {
        defer { self = Self() }
        return mode
    }

    public static func isHorizontal(_ horizontal: Double, vertical: Double) -> Bool {
        abs(horizontal) > abs(vertical) * 1.3
    }

    public static func dayStep(horizontal: Double, predicted: Double) -> Int {
        guard abs(horizontal) > 55 || abs(predicted - horizontal) > 80 else { return 0 }
        return horizontal > 0 ? -1 : 1
    }
}
