import SwiftUI

// Measure in content coordinates so scrolling itself never triggers another correction.
struct TimelineTripTops: PreferenceKey {
    static let defaultValue: [String: CGFloat] = [:]

    static func reduce(value: inout [String: CGFloat], nextValue: () -> [String: CGFloat]) {
        value.merge(nextValue(), uniquingKeysWith: { _, next in next })
    }
}

extension View {
    func timelineTripTop(_ key: String) -> some View {
        background {
            GeometryReader { proxy in
                Color.clear.preference(key: TimelineTripTops.self, value: [
                    key: proxy.frame(in: .named(SmartShiftPageLayout.scrollSpace)).minY
                ])
            }
        }
    }
}

extension EnvironmentValues {
    @Entry var pinTimelineTrip: (String) -> Void = { _ in }
}

final class TimelineTripAnchor {
    struct Layout: Equatable {
        let tops: [String: CGFloat]
        let updating: Bool
    }

    var offset: CGFloat = 0
    private var tops: [String: CGFloat] = [:]
    private var pinned: (key: String, viewportY: CGFloat)?

    func pin(_ key: String) {
        pinned = tops[key].map { (key, $0 - offset) }
    }

    func cancel() { pinned = nil }

    // Grouping changes immediately. Repricing can then add or remove a charge above the same stop.
    func update(_ positions: [String: CGFloat], updating: Bool) -> CGFloat? {
        defer {
            tops = positions
            if !updating { cancel() }
        }
        guard let pinned, let top = positions[pinned.key] else { return nil }
        let target = max(0, top - pinned.viewportY)
        return abs(target - offset) > 0.5 ? target : nil
    }
}
