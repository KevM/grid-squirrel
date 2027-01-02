import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

struct DayChartDisplayTests {
    private let start = Date(timeIntervalSince1970: 0)

    private func display(compact: Bool = false, dashboard: Bool = false) -> DayChartDisplay {
        let day = EnergyFlowDay(
            day: "1970-01-01", dayStart: start, solarWh: [100, 200], loadWh: [50, 25],
            gridWh: [], batteryWh: [], batterySoc: [50, 70]
        )
        let model = DayChartModel(day: day, forecast: [], now: start.addingTimeInterval(3600), timeZone: .gmt)
        var filter = DayChartFilter.all
        filter.toggle(.solar)
        return DayChartDisplay(
            model: model, compact: compact, isDashboard: dashboard, activeFilter: filter,
            selectedTime: start, visibleRange: start ... start.addingTimeInterval(3600),
            expanded: .init(power: false, soc: true)
        )
    }

    @Test func compactPreviewIgnoresZoomFilterAndSelection() {
        let preview = display(compact: true)
        #expect(preview.series == DayChartSeries.allCases)
        #expect(preview.activeXDomain == preview.fullXDomain)
        #expect(preview.selection == nil)
        #expect(preview.showCoveredArea && preview.showForecastLine)
        #expect(preview.showPowerChart && !preview.showSocChart)
    }

    @Test func explorationUsesSelectedChargeAndHidesSolarOverlays() {
        let chart = display()
        #expect(chart.socDisplayPercent == "50%")
        #expect(chart.spanHours == 1)
        #expect(!chart.showCoveredArea && !chart.showForecastLine)
        #expect(chart.showExpectedUseLine)
        #expect(chart.showSocChart && !chart.showPowerChart)
        #expect(display(dashboard: true).showPowerChart)
    }

    @Test(arguments: [true, false], [true, false])
    func disclosureAlwaysLeavesAChartOpen(power: Bool, soc: Bool) {
        let before = DayChartDisplay.Expansion(power: power, soc: soc)
        let energy = before.toggling(.power)
        let battery = before.toggling(.soc)
        #expect(energy.power != power)
        #expect(battery.soc != soc)
        #expect(energy.power || energy.soc)
        #expect(battery.power || battery.soc)
    }
}
