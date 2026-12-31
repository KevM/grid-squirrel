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

        func color(in scheme: ColorScheme) -> Color {
            switch self {
            case .low: .red
            case .near: .orange
            case .normal:
                if scheme == .dark {
                    Color(red: 0.33, green: 0.80, blue: 0.43)
                } else {
                    Color(red: 0.12, green: 0.59, blue: 0.26)
                }
            }
        }
    }

    @Environment(\.colorScheme) private var scheme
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
                var previous: (point: CGPoint, color: Color)?
                for mark in marks {
                    guard let level = mark.level else {
                        previous = nil
                        continue
                    }
                    let bounds = proxy[mark.bounds]
                    let point = CGPoint(x: Self.position(level, width: size.width),
                                        y: mark.tail ? bounds.maxY : bounds.midY)
                    let color = Self.tone(level, floor: floor).color(in: scheme)
                    if let previous {
                        draw(from: previous, to: (point, color), in: &context)
                    } else if mark.key == "now" {
                        draw(from: (CGPoint(x: point.x, y: 0), color), to: (point, color), in: &context)
                    }
                    if !mark.tail {
                        let radius: CGFloat = mark.key == selected ? 5 : 3
                        let frame = CGRect(x: point.x - radius, y: point.y - radius,
                                           width: radius * 2, height: radius * 2)
                        context.fill(Path(ellipseIn: frame), with: .color(color))
                    }
                    previous = (point, color)
                }
                if let previous, previous.point.y < size.height {
                    let end = CGPoint(x: previous.point.x, y: size.height)
                    draw(from: previous, to: (end, previous.color), in: &context)
                }
            }
            .background(.secondary.opacity(0.09))
            .clipShape(RoundedRectangle(cornerRadius: 9))
        }
        .accessibilityHidden(true)
        .allowsHitTesting(false)
    }

    private func draw(from first: (point: CGPoint, color: Color), to last: (point: CGPoint, color: Color),
                      in context: inout GraphicsContext) {
        let start = first.point
        let end = last.point
        guard end.y > start.y else { return }
        var line = Path()
        line.move(to: start)
        line.addLine(to: end)
        var fill = line
        fill.addLine(to: CGPoint(x: 0, y: end.y))
        fill.addLine(to: CGPoint(x: 0, y: start.y))
        fill.closeSubpath()

        // Blend warning colors between events so a low destination never recolors the whole preceding drive.
        let colors = Gradient(colors: [first.color, last.color])
        let tint = GraphicsContext.Shading.linearGradient(
            colors, startPoint: CGPoint(x: 0, y: start.y), endPoint: CGPoint(x: 0, y: end.y))
        var area = context
        area.opacity = scheme == .dark ? 0.46 : 0.40
        area.fill(fill, with: tint)
        if first.color == last.color {
            let gradient = Gradient(colors: [.clear, last.color.opacity(0.45)])
            area.fill(fill, with: .linearGradient(gradient, startPoint: .zero,
                                                  endPoint: CGPoint(x: max(start.x, end.x), y: 0)))
        }
        var edge = context
        edge.opacity = 0.65
        edge.stroke(line, with: tint, lineWidth: 1)
    }
}
