import SwiftUI

enum WeekPanelSize: CaseIterable {
    case card, half, list

    func height(available: CGFloat, accessible: Bool) -> CGFloat {
        let compact = min(available * 0.75, accessible ? 330 : 250)
        let expanded = min(available, max(compact + 150, available * 0.82))
        switch self {
        case .card: return compact
        case .half: return (compact + expanded) / 2
        case .list: return expanded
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

/// The handle owns the vertical gesture. Rows can scroll and the compact card can page independently.
struct WeekTripPanel<Content: View>: View {
    @Binding var size: WeekPanelSize
    let available: CGFloat
    @ViewBuilder let content: (Bool) -> Content
    @GestureState private var drag: CGFloat = 0
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let accessible = typeSize.isAccessibilitySize
        let height = size.height(available: available, accessible: accessible)
        let minimum = WeekPanelSize.card.height(available: available, accessible: accessible)
        let maximum = WeekPanelSize.list.height(available: available, accessible: accessible)
        let compact = size.snap(translation: drag, available: available, accessible: accessible) == .card
        VStack(spacing: 0) {
            Capsule().fill(.secondary.opacity(0.55)).frame(width: 40, height: 5)
                .frame(maxWidth: .infinity, minHeight: 44)
                .contentShape(Rectangle())
                .gesture(DragGesture(minimumDistance: 4, coordinateSpace: .global)
                    .updating($drag) { value, state, _ in state = value.translation.height }
                    .onEnded { value in
                        size = size.snap(translation: value.predictedEndTranslation.height,
                                         available: available, accessible: accessible)
                    })
                .onTapGesture { size = size == .card ? .list : .card }
                .accessibilityElement()
                .accessibilityLabel(size == .card ? "Expand trip list" : "Collapse to map")
                .accessibilityAddTraits(.isButton)
                .accessibilityAction { size = size == .card ? .list : .card }
            content(compact).frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .frame(height: min(maximum, max(minimum, height - drag)))
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 24))
        .clipShape(RoundedRectangle(cornerRadius: 24))
        .shadow(color: .black.opacity(0.14), radius: 8, y: 3)
        .animation(reduceMotion ? nil : .snappy, value: size)
    }
}
