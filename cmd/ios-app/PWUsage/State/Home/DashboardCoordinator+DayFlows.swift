import Foundation
import PWUsageCore

extension DashboardCoordinator {
    private func dayLoader(for date: Date, timeZone: TimeZone) -> DayFlowLoader {
        DayFlowLoader(date: date, timeZone: timeZone, siteID: selectedSiteID, accountScopeID: accountScopeID,
                      history: history, api: api as? any SiteDaysAPI)
    }

    func refreshTodayFlowDay() async {
        guard let timeZone = knownSiteTimeZone else {
            todayFlowDay = nil
            return
        }
        let generation = siteGeneration
        let loader = dayLoader(for: now(), timeZone: timeZone)
        if let summary = loader.matching(today.response?.day) {
            todayFlowDay = summary
            return
        }
        guard let scope = loader.scope else {
            todayFlowDay = nil
            return
        }
        func stillToday() -> Bool {
            generation == siteGeneration && !Task.isCancelled && knownSiteTimeZone == timeZone
                && SolarHistoryStore.dayString(now(), timeZone: timeZone) == loader.day
        }
        let stored = await loader.stored()
        guard stillToday() else { return }
        // A summary can finish while the disk read is suspended.
        if let reading = loader.matching(today.response?.day) ?? stored {
            todayFlowDay = reading
        } else if todayFlowDay?.day != loader.day {
            todayFlowDay = nil
        }
        if todayFlowDay == nil, canRequestAccountData {
            let reading = await loader.fetch(for: .todayPreview) { stillToday() && canRequestAccountData }
            guard stillToday(), canRequestAccountData else { return }
            if todayFlowDay == nil { todayFlowDay = reading }
        }
        // The chart can use the saved plan before the Bill tab opens.
        if savingsTimeline == nil, let saved = await tariffRepository.saved(for: scope)?.timeline,
           stillToday(), savingsTimeline == nil {
            savingsTimeline = saved
        }
    }

    func flowDay(for dayStart: Date, timeZone: TimeZone) async -> EnergyFlowDay? {
        let generation = siteGeneration
        let loader = dayLoader(for: dayStart, timeZone: timeZone)
        if let todayFlowDay, todayFlowDay.day == loader.day { return todayFlowDay }
        if let summary = loader.matching(today.response?.day) { return summary }
        if let stored = await loader.stored() {
            guard generation == siteGeneration, !Task.isCancelled else { return nil }
            return stored
        }
        return await loader.fetch(for: .navigation) {
            generation == siteGeneration && canRequestAccountData
        }
    }

    /// Splits any day into rate periods from the saved rate plan, or empty when no plan covers it.
    func rateBands(for day: EnergyFlowDay) -> [DayChartRateBand] {
        guard let timeZone = knownSiteTimeZone,
              let timeline = savingsTimeline, let resolver = RatePeriodResolver(timeline: timeline) else {
            return []
        }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let dayEnd = calendar.date(byAdding: .day, value: 1, to: day.dayStart)
            ?? day.dayStart.addingTimeInterval(86_400)
        return DayChartRateBands.bands(from: day.dayStart, to: dayEnd) {
            resolver.scheduleMatch(at: $0)?.window.touName
        }
    }

    /// Splits today into rate periods from the rate plan. Runs when the day or the plan changes, not
    /// on every render, since it resolves the plan for each 5-minute slot.
    func updateTodayRateBands() {
        let bands = todayFlowDay.map(rateBands(for:)) ?? []
        if bands != todayRateBands { todayRateBands = bands }
    }

    /// The day screen opened: show what the phone holds now, then catch up with the server if behind.
    func dayScreenAppeared() async {
        let generation = siteGeneration
        await refreshTodayFlowDay()
        guard generation == siteGeneration, !Task.isCancelled else { return }
        loadTodayForecastIfMissing()
        if let response = bill.response { await refreshFlowConsumers(for: response, generation: generation) }
    }

    func refreshFlowConsumers(for response: MobileBillResponse, generation: Int) async {
        if solarAnalysis.usesServer {
            await catchUpToday(to: response.sources.energyDataThrough, generation: generation)
        } else {
            await syncSavingsFlows(for: response, generation: generation)
        }
    }

    /// The bill can see newer stored readings than the chart. Revalidate just Today without asking Tesla to import.
    private func catchUpToday(to through: Date?, generation: Int) async {
        guard generation == siteGeneration, canRequestAccountData, !Task.isCancelled, scheduler[.today] == nil,
              let through, let local = todayFlowDay, let timeZone = knownSiteTimeZone else { return }
        let siteZone = SiteTimeZone(timeZone)
        let localDate = siteZone.localDayString(for: now())
        guard local.day == localDate, siteZone.localDayString(for: through) == localDate else { return }
        let localThrough = TodayEnergySummary(flowDay: local).energyDataThrough ?? .distantPast
        guard through > localThrough else { return }
        await requestToday(mode: .checkOnly).value
    }

    /// The day charts draw the published solar forecast, which otherwise only loads when Bill or
    /// Smart Shift appears. Loads it once when missing; the provider caches keep repeat loads cheap.
    func loadTodayForecastIfMissing() {
        guard solar.publication == nil, !solar.isPending else { return }
        Task { await loadTimingDetailAppeared(surface: nil) }
    }

    /// The published day is yesterday's (or older): the site-local date rolled over while the app ran.
    var todayFlowDayIsFromEarlierDay: Bool {
        guard let day = todayFlowDay?.day, let timeZone = siteTimeZone else { return false }
        return day != SolarHistoryStore.dayString(now(), timeZone: timeZone)
    }
}
