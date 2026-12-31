import SwiftUI

struct GaugeAnchor {
    let key: String
    let level: Double?
    let bounds: Anchor<CGRect>
    let tail: Bool
}

struct GaugeMarks: PreferenceKey {
    static var defaultValue: [GaugeAnchor] { [] }
    static func reduce(value: inout [GaugeAnchor], nextValue: () -> [GaugeAnchor]) {
        value += nextValue()
    }
}

extension View {
    func gaugeMark(_ key: String, _ level: Double?, tail: Bool = false) -> some View {
        anchorPreference(key: GaugeMarks.self, value: .bounds) {
            [GaugeAnchor(key: key, level: level, bounds: $0, tail: tail)]
        }
    }
}

struct SmartShiftGauge: View {
    enum Tone {
        case low, near, normal

        var color: Color {
            switch self {
            case .low: .red
            case .near: .orange
            case .normal: .mint
            }
        }
    }

    let marks: [GaugeAnchor]
    let floor: Double
    let selected: String?

    static func tone(_ level: Double, floor: Double) -> Tone {
        level < floor ? .low : level <= floor + 5 ? .near : .normal
    }

    static func position(_ level: Double, width: CGFloat) -> CGFloat {
        5 + max(0, width - 10) * min(100, max(0, level)) / 100
    }

    var body: some View {
        GeometryReader { proxy in
            Canvas { context, size in
                var previous: CGPoint?
                for mark in marks {
                    guard let level = mark.level else {
                        previous = nil
                        continue
                    }
                    let bounds = proxy[mark.bounds]
                    let point = CGPoint(x: Self.position(level, width: size.width),
                                        y: mark.tail ? bounds.maxY : bounds.midY)
                    let color = Self.tone(level, floor: floor).color
                    if let previous {
                        draw(from: previous, to: point, color: color, in: &context)
                    }
                    if !mark.tail {
                        let radius: CGFloat = mark.key == selected ? 5 : 3
                        let frame = CGRect(x: point.x - radius, y: point.y - radius,
                                           width: radius * 2, height: radius * 2)
                        context.fill(Path(ellipseIn: frame), with: .color(color))
                    }
                    previous = point
                }
            }
            .background(.secondary.opacity(0.075), in: RoundedRectangle(cornerRadius: 9))
        }
        .accessibilityHidden(true)
        .allowsHitTesting(false)
    }

    private func draw(from start: CGPoint, to end: CGPoint, color: Color, in context: inout GraphicsContext) {
        var line = Path()
        line.move(to: start)
        line.addLine(to: end)
        var fill = line
        fill.addLine(to: CGPoint(x: 0, y: end.y))
        fill.addLine(to: CGPoint(x: 0, y: start.y))
        fill.closeSubpath()
        context.fill(fill, with: .linearGradient(Gradient(colors: [color.opacity(0.04), color.opacity(0.24)]),
                                                 startPoint: .zero, endPoint: CGPoint(x: max(start.x, end.x), y: 0)))
        context.stroke(line, with: .color(color), lineWidth: 2)
    }
}
