import PWUsageCore
import SwiftUI

extension DayEnergyView {
    var fallbackSwipeGesture: some Gesture {
        DragGesture(minimumDistance: 16, coordinateSpace: .global)
            .onChanged { value in
                let horizontal = value.translation.width
                let vertical = value.translation.height
                guard DayChartDrag.isHorizontal(horizontal, vertical: vertical) else { return }
                handleSwipeChanged(horizontal)
            }
            .onEnded { value in
                let horizontal = value.translation.width
                let vertical = value.translation.height
                let step = DayChartDrag.dayStep(horizontal: horizontal, predicted: value.predictedEndTranslation.width)
                handleSwipeEnded(DayChartDrag.isHorizontal(horizontal, vertical: vertical) ? step : 0)
            }
    }

    func handleSwipeChanged(_ translation: CGFloat) {
        browser.drag(translation, now: coordinator.now(), timeZone: timeZone)
    }

    func handleSwipeEnded(_ delta: Int) {
        let now = coordinator.now()
        let move = browser.destination(by: delta, now: now, timeZone: timeZone)
        withAnimation(.snappy(duration: move == .none ? 0.22 : 0.28)) {
            browser.finishSwipe(move, now: now, timeZone: timeZone)
        }
    }

    var dayTransition: AnyTransition {
        let slide: AnyTransition = if browser.direction == .earlier {
            .asymmetric(insertion: .move(edge: .leading), removal: .move(edge: .trailing))
        } else if browser.direction == .later {
            .asymmetric(insertion: .move(edge: .trailing), removal: .move(edge: .leading))
        } else {
            .opacity
        }
        return slide.combined(with: .opacity)
    }

    func selectDay(_ date: Date?, animated: Bool = false) {
        withAnimation(animated ? .snappy(duration: 0.28) : nil) {
            browser.select(date, now: coordinator.now(), timeZone: timeZone)
        }
    }
}
