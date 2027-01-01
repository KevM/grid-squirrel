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

    /// Whether a later day is allowed: forward stops at `DayEnergyNavigation.maxDaysAhead`.
    var canStepForward: Bool {
        DayEnergyNavigation.canStepForward(from: browser.selection, now: coordinator.now(), timeZone: timeZone)
    }

    func handleSwipeChanged(_ translation: CGFloat) {
        if translation < 0, !canStepForward {
            swipeOffset = translation * 0.2
        } else {
            swipeOffset = translation
        }
    }

    func handleSwipeEnded(_ delta: Int) {
        if delta == 0 || (delta > 0 && !canStepForward) {
            withAnimation(.snappy(duration: 0.22)) { swipeOffset = 0 }
            return
        }
        stepDay(by: delta)
    }

    var dayTransition: AnyTransition {
        let slide: AnyTransition = if transitionDirection < 0 {
            .asymmetric(insertion: .move(edge: .leading), removal: .move(edge: .trailing))
        } else if transitionDirection > 0 {
            .asymmetric(insertion: .move(edge: .trailing), removal: .move(edge: .leading))
        } else {
            .opacity
        }
        return slide.combined(with: .opacity)
    }

    func stepDay(by delta: Int) {
        if delta > 0, !canStepForward { return }
        let target = DayEnergyNavigation.stepped(
            browser.selection, by: delta, now: coordinator.now(), timeZone: timeZone
        )
        transitionDirection = delta < 0 ? -1 : 1
        selectDay(target, animated: true)
    }

    func selectDay(_ date: Date?, animated: Bool = false) {
        let now = coordinator.now()
        landscapeSelectedTime = nil
        landscapeVisibleRange = nil
        if !animated {
            transitionDirection = 0
            swipeOffset = 0
            browser.select(date, now: now, timeZone: timeZone)
            return
        }
        withAnimation(.snappy(duration: 0.28)) {
            swipeOffset = 0
            browser.select(date, now: now, timeZone: timeZone)
        }
    }
}
