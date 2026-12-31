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
    private var releaseAt: ContinuousClock.Instant?
    private var pinned: (key: String, viewportY: CGFloat)?

    func pin(_ key: String) {
        releaseAt = nil
        pinned = tops[key].map { (key, $0 - offset) }
    }

    func cancel() { pinned = nil }

    // Grouping changes immediately. Repricing can then add or remove a charge above the same stop.
    func update(_ positions: [String: CGFloat], updating: Bool, now: ContinuousClock.Instant = .now) -> CGFloat? {
        tops = positions
        if let releaseAt, now >= releaseAt { cancel() }
        guard let pinned else { return nil }
        // The forecast can settle before the hero and charge rows reach their final heights.
        // Keep the anchor for subsequent layout passes without delaying any correction.
        if updating {
            releaseAt = nil
        } else if releaseAt == nil {
            releaseAt = now.advanced(by: .milliseconds(500))
        }
        guard let top = positions[pinned.key] else { return nil }
        let target = max(0, top - pinned.viewportY)
        return abs(target - offset) > 0.5 ? target : nil
    }
}
