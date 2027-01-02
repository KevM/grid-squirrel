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
