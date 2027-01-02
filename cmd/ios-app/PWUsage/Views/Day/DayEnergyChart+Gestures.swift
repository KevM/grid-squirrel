import Charts
import PWUsageCore
import SwiftUI

extension DayEnergyChart {
    func chartInteractionOverlay(_ proxy: ChartProxy) -> some View {
        GeometryReader { geometry in
            Color.clear
                .contentShape(Rectangle())
                .onContinuousHover(coordinateSpace: .global) { phase in
                    guard isDashboard else { return }
                    switch phase {
                    case let .active(point):
                        selectedTime = date(at: point, proxy: proxy, geometry: geometry)
                    case .ended:
                        selectedTime = nil
                    }
                }
                .gesture(isDashboard ? nil : dragInteractionGesture(proxy: proxy, geometry: geometry))
                .simultaneousGesture(isDashboard ? DragGesture(minimumDistance: 10, coordinateSpace: .global)
                    .onChanged { value in
                        if abs(value.translation.width) > abs(value.translation.height) {
                            selectedTime = date(at: value.location, proxy: proxy, geometry: geometry)
                        }
                    }
                    .onEnded { _ in selectedTime = nil } : nil)
                .onTapGesture(count: 2) {
                    if display.isZoomed { visibleRange = nil }
                }
        }
    }

    /// Locks on the first 14 pt of movement: fast horizontal flicks swipe between days with live tracking
    /// (never flashing the scrubber); deliberate drags scrub immediately; zoomed drags pan.
    private func dragInteractionGesture(proxy: ChartProxy, geometry: GeometryProxy) -> some Gesture {
        DragGesture(minimumDistance: 0, coordinateSpace: .global)
            .onChanged { value in
                handleDragChanged(value, proxy: proxy, geometry: geometry)
            }
            .onEnded { value in
                handleDragEnded(value, proxy: proxy, geometry: geometry)
            }
    }

    private func handleDragChanged(
        _ value: DragGesture.Value,
        proxy: ChartProxy,
        geometry: GeometryProxy
    ) {
        let horizontal = value.translation.width
        drag.update(horizontal: horizontal, vertical: value.translation.height,
                    at: value.time, zoomed: display.isZoomed)
        switch drag.mode {
        case .swipingDay:
            selectedTime = nil
            swipe?.onChanged(horizontal)
        case .scrubbing:
            selectedTime = date(at: value.location, proxy: proxy, geometry: geometry)
        case .panning:
            panVisibleRange(horizontal: horizontal, proxy: proxy, geometry: geometry)
        case .undecided:
            break
        }
    }

    private func panVisibleRange(horizontal: CGFloat, proxy: ChartProxy, geometry: GeometryProxy) {
        let plotWidth = proxy.plotFrame.map { geometry[$0].width } ?? geometry.size.width
        guard plotWidth > 0 else { return }
        let base = panBaseRange ?? display.activeXDomain
        if panBaseRange == nil { panBaseRange = base }
        selectedTime = nil
        let fractionDelta = -Double(horizontal / plotWidth)
        visibleRange = DayChartZoom.pannedRange(from: base, bounds: display.fullXDomain, fractionDelta: fractionDelta)
    }

    private func handleDragEnded(
        _ value: DragGesture.Value,
        proxy: ChartProxy,
        geometry: GeometryProxy
    ) {
        panBaseRange = nil
        switch drag.finish() {
        case .swipingDay:
            swipe?.onEnded(DayChartDrag.dayStep(
                horizontal: value.translation.width, predicted: value.predictedEndTranslation.width))
        case .scrubbing:
            selectedTime = nil
        case .panning:
            break
        case .undecided:
            if display.isZoomed {
                selectedTime = selectedTime == nil
                    ? date(at: value.location, proxy: proxy, geometry: geometry)
                    : nil
            }
        }
    }

    var magnifyGesture: some Gesture {
        MagnifyGesture()
            .onChanged { value in
                let base = pinchBaseRange ?? display.activeXDomain
                if pinchBaseRange == nil { pinchBaseRange = base }
                selectedTime = nil
                drag = DayChartDrag()
                panBaseRange = nil
                visibleRange = DayChartZoom.zoomedRange(
                    from: base,
                    bounds: display.fullXDomain,
                    magnification: value.magnification,
                    anchorFraction: Double(value.startAnchor.x)
                )
            }
            .onEnded { _ in
                pinchBaseRange = nil
            }
    }

    private func date(at globalLocation: CGPoint, proxy: ChartProxy, geometry: GeometryProxy) -> Date? {
        guard let frameAnchor = proxy.plotFrame else { return nil }
        let plotOriginX = geometry.frame(in: .global).minX + geometry[frameAnchor].minX
        return proxy.value(atX: globalLocation.x - plotOriginX, as: Date.self)
    }
}
