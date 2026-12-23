import Charts
import PWUsageCore
import SwiftUI

struct SmartShiftBatteryChart: View {
    let projection: EvBatteryProjection
    @State private var selection: Double?
    @State private var compare = true
    @Environment(\.dynamicTypeSize) private var typeSize
    private var hasCharge: Bool { !projection.windows.isEmpty }
    private var floor: Int { Int(projection.floor.rounded()) }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(chartTitle).font(.subheadline.weight(.medium)).monospacedDigit()
            chart
            Label("Minimum \(floor)%", systemImage: "minus")
                .foregroundStyle(Color.primary)
            ForEach(projection.windows, id: \.interval.start) { window in
                Label {
                    let range = window.interval.start ..< window.interval.end
                    Text("\(windowStyle.format(range)) · to \(Int(window.target.rounded()))%")
                } icon: {
                    Image(systemName: "bolt.fill").foregroundStyle(.green)
                }
            }
            if hasCharge {
                Toggle(isOn: $compare) {
                    Label("Compare without charging", systemImage: "ellipsis")
                }
                .tint(.emphasis)
            }
            Text(explanation).font(.subheadline)
        }
        .font(.footnote)
        .environment(\.timeZone, projection.timeZone)
    }

    private var windowStyle: Date.IntervalFormatStyle {
        var style = Date.IntervalFormatStyle().weekday().hour().minute()
        style.timeZone = projection.timeZone
        return style
    }

    // Past depletion, further driving depends on an unplanned charge. Leave that part of the chart blank.
    private func lastIndex(_ level: KeyPath<EvBatteryProjection.Day, Double>) -> Int {
        guard let depleted = projection.days.firstIndex(where: { $0[keyPath: level] <= 0 }) else {
            return projection.days.count
        }
        return depleted + 1
    }

    private var selectedIndex: Int? {
        selection.map { min(lastIndex(\.planned), max(0, Int($0.rounded()))) }
    }

    private var chartTitle: String {
        guard let index = selectedIndex, index > 0 else { return "Estimated battery at day’s end" }
        let day = projection.days[index - 1]
        let value = Int(day.planned.rounded())
        let title = "\(weekday(day.date)) at day’s end · \(value)%"
        guard compare, hasCharge, index <= lastIndex(\.withoutCharging) else { return title }
        return title + " · \(Int(day.withoutCharging.rounded()))% without charging"
    }

    private var explanation: String {
        if projection.needsChargingStop {
            return "Even a full charge may leave you below \(floor)%. The chart includes only home charging."
        }
        if let low = projection.days.first(where: { $0.planned < projection.floor }) {
            return "You may finish \(weekday(low.date)) below \(floor)%. Check your charging plan."
        }
        if hasCharge, let low = projection.days.first(where: { $0.withoutCharging < projection.floor }) {
            return "Without charging, you may finish \(weekday(low.date)) below \(floor)%."
        }
        return "You’re on track to end each of the next 7 days at or above \(floor)%."
    }

    private func weekday(_ date: Date) -> String {
        var style = Date.FormatStyle().weekday(.wide)
        style.timeZone = projection.timeZone
        return date.formatted(style)
    }

    private var chart: some View {
        Chart {
            if let selectedIndex {
                RuleMark(x: .value("Selected day", Double(selectedIndex)))
                    .foregroundStyle(Color.emphasis.opacity(0.45))
                    .accessibilityHidden(true)
            }
            RuleMark(y: .value("Minimum", projection.floor))
                .lineStyle(StrokeStyle(lineWidth: 1.5, dash: [6, 4]))
                .foregroundStyle(Color.secondary)
            ForEach(0 ... projection.days.count, id: \.self) { index in
                let day = index == 0 ? nil : projection.days[index - 1]
                let level = day?.planned ?? projection.current
                if day?.charging == true {
                    RectangleMark(xStart: .value("Start", Double(index) - 0.45),
                                  xEnd: .value("End", Double(index) + 0.45))
                        .foregroundStyle(Color.green.opacity(0.14))
                        .accessibilityHidden(true)
                }
                if hasCharge && compare && index <= lastIndex(\.withoutCharging) {
                    line(index, level: day?.withoutCharging ?? projection.current, comparison: true)
                }
                if index <= lastIndex(\.planned) {
                    line(index, level: level, comparison: false)
                    PointMark(x: .value("Day", Double(index)), y: .value("Battery", level))
                        .symbolSize(32)
                        .foregroundStyle(Color.emphasis)
                        .accessibilityHidden(true)
                }
            }
        }
        .chartYScale(domain: 0 ... 100)
        .chartXScale(domain: -0.5 ... 7.5)
        .chartXSelection(value: $selection)
        .chartYAxis {
            AxisMarks(position: .leading, values: [0, 50, 100]) { tick in
                AxisGridLine()
                AxisValueLabel { if let value = tick.as(Int.self) { Text("\(value)%") } }
            }
        }
        .chartXAxis(.hidden)
        .chartPlotStyle { plot in
            plot.overlay(alignment: .bottom) {
                HStack(spacing: 0) {
                    ForEach(0 ... projection.days.count, id: \.self) { index in
                        Color.clear.frame(maxWidth: .infinity, maxHeight: 1)
                            .overlay {
                                if typeSize < .xxLarge || index.isMultiple(of: 2) {
                                    Text(label(index)).font(.caption2).fixedSize()
                                }
                            }
                    }
                }
                .foregroundStyle(Color.primary)
                .offset(y: typeSize.isAccessibilitySize ? 20 : 13)
                .allowsHitTesting(false)
                .accessibilityHidden(true)
            }
        }
        .frame(height: typeSize.isAccessibilitySize ? 200 : 150)
        .padding(.bottom, typeSize.isAccessibilitySize ? 30 : 20)
    }

    private func label(_ index: Int) -> String {
        guard index > 0 else { return "Now" }
        var style = Date.FormatStyle().weekday(.abbreviated)
        style.timeZone = projection.timeZone
        return projection.days[index - 1].date.formatted(style)
    }

    private func line(_ index: Int, level: Double, comparison: Bool) -> some ChartContent {
        let title = comparison ? "Without charging" : "Projected battery"
        return LineMark(x: .value("Day", Double(index)), y: .value("Battery", level),
                        series: .value("Scenario", title))
            .lineStyle(StrokeStyle(lineWidth: comparison ? 2 : 3, lineCap: .round, dash: comparison ? [1, 5] : []))
            .foregroundStyle(comparison ? Color.secondary : Color.emphasis)
            .accessibilityLabel("\(title), \(label(index))")
            .accessibilityValue("\(Int(level.rounded()))%")
    }
}
