import SwiftUI

/// The handle owns the vertical gesture. Rows can scroll and the compact card can page independently.
struct WeekTripPanel<Content: View>: View {
    @Binding var size: WeekPanelSize
    let available: CGFloat
    @ViewBuilder let content: () -> Content
    @GestureState private var drag: CGFloat = 0
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let accessible = typeSize.isAccessibilitySize
        let height = size.height(available: available, accessible: accessible)
        let minimum = WeekPanelSize.compact.height(available: available, accessible: accessible)
        let maximum = WeekPanelSize.details.height(available: available, accessible: accessible)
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
                .onTapGesture { size = size.tapped }
                .accessibilityElement()
                .accessibilityLabel(size == .details ? "Show less" : "Show details")
                .accessibilityAdjustableAction { direction in
                    switch direction {
                    case .increment: size = size.increased
                    case .decrement: size = size.decreased
                    @unknown default: break
                    }
                }
                .accessibilityAddTraits(.isButton)
                .accessibilityAction { size = size.tapped }
            content().frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .frame(height: min(maximum, max(minimum, height - drag)))
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 24))
        .clipShape(RoundedRectangle(cornerRadius: 24))
        .shadow(color: .black.opacity(0.14), radius: 8, y: 3)
        .animation(reduceMotion ? nil : .snappy, value: size)
    }
}
