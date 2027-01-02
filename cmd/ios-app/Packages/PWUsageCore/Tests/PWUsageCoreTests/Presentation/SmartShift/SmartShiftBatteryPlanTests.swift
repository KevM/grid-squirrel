import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

struct SmartShiftBatteryPlanTests {
    static let madeAt = "2026-12-10T01:00:00Z"
    let before = EvPlanFixtures.date("2026-12-10T02:00:00Z")
    let after = EvPlanFixtures.date("2026-12-11T09:00:00Z")

    func plan(jobID: String = "car-1", source: String) -> EvVehicleChargePlan {
        EvVehicleChargePlan(
            vehicleJobId: jobID, vehicleName: "Car", capacityKwh: 75, targetStateOfCharge: 80, comfortFloorPct: 20,
            estimatedSoc: EvVehicleCurrentSoc(
                socPct: 55, source: source, confidence: "estimated", recordedAt: Self.madeAt),
            status: "covered", total10DayWallKwh: 0, coveredDays: 10, dailyTotals: [], charge1: nil)
    }

    func forecast(_ plans: [EvVehicleChargePlan]) -> EvCalendarForecast {
        EvPlanFixtures.forecast(generatedAt: Self.madeAt, vehicles: plans)
    }

    @Test func aCurrentPlanOfThisCarIsUsed() {
        let found = SmartShiftBatteryLevel.serverPlan(
            in: forecast([plan(source: "manual")]), jobID: "car-1", now: before)
        #expect(found?.vehicleJobId == "car-1")
    }

    @Test func anExpiredEstimateIsKeptBecauseItIsNewerThanTheSavedLevel() {
        let found = SmartShiftBatteryLevel.serverPlan(
            in: forecast([plan(source: "estimate")]), jobID: "car-1", now: after)
        #expect(found?.estimatedSoc.socPct == 55)
    }

    @Test func anExpiredManualLevelIsTheSavedLevelAndIsDropped() {
        #expect(SmartShiftBatteryLevel.serverPlan(
            in: forecast([plan(source: "manual")]), jobID: "car-1", now: after) == nil)
    }

    @Test func anEstimateOlderThanTheOwnersEditIsDropped() {
        let made = forecast([plan(source: "estimate")])
        #expect(SmartShiftBatteryLevel.serverPlan(
            in: made, jobID: "car-1", now: after, predatingEdit: Self.madeAt) == nil)
        #expect(SmartShiftBatteryLevel.serverPlan(
            in: made, jobID: "car-1", now: after, predatingEdit: "2026-12-09T00:00:00Z")?.vehicleJobId == "car-1")
    }

    @Test func aCurrentPlanOlderThanTheOwnersEditIsDropped() {
        let made = forecast([plan(source: "manual")])
        #expect(SmartShiftBatteryLevel.serverPlan(
            in: made, jobID: "car-1", now: before, predatingEdit: Self.madeAt) == nil)
    }

    @Test func neverAnotherCarsPlanOrNoForecast() {
        let other = forecast([plan(jobID: "car-2", source: "estimate")])
        #expect(SmartShiftBatteryLevel.serverPlan(in: other, jobID: "car-1", now: before) == nil)
        #expect(SmartShiftBatteryLevel.serverPlan(in: nil, jobID: "car-1", now: before) == nil)
    }
}

struct SmartShiftExpiryWatchTests {
    let state = EvForecastState.loaded(EvPlanFixtures.forecast(
        vehicles: [EvPlanFixtures.plan(jobID: "car-1", chargeEndAt: "2026-12-10T10:00:00Z")]))

    func watch(selected: Bool = true, at iso: String) -> SmartShiftExpiryWatch {
        SmartShiftExpiryWatch(state: state, isSelected: selected, now: EvPlanFixtures.date(iso))
    }

    @Test func theKeyHoldsStillUntilThePlanRunsOut() {
        let early = watch(at: "2026-12-10T02:00:00Z")
        #expect(early == watch(at: "2026-12-10T03:00:00Z"), "a redraw before the end must not restart the wait")
        #expect(early.next == EvPlanFixtures.date("2026-12-10T10:00:00Z"))
        #expect(early.expired == nil)
    }

    @Test func aPlanThatRanOutIsFlaggedWhateverTheContent() {
        let ran = watch(at: "2026-12-10T10:00:01Z")
        #expect(ran.expired == EvPlanFixtures.date("2026-12-10T10:00:00Z"))
        #expect(ran.next == nil)
    }

    @Test func aPageOutOfViewWatchesNothingUntilItIsSelected() {
        let hidden = watch(selected: false, at: "2026-12-10T11:00:00Z")
        #expect(hidden.expired == nil && hidden.next == nil)
    }
}

struct SmartShiftScreenRouteTests {
    @Test func timelineAndForecastWaitOnTheSamePage() {
        func route(_ pass: SmartShiftScreenRoute.Pass, pending: Bool) -> SmartShiftScreenRoute {
            SmartShiftScreenRoute.resolve(jobsUnavailable: false, jobsLoading: false, hasJob: true,
                                          pass: pass, billUnavailable: false, timelinePending: pending)
        }
        #expect(route(.waiting, pending: false) == .loading)
        #expect(route(.answered, pending: true) == .loading)
        #expect(route(.answered, pending: false) == .page)
    }

    @Test func theLoadingPageIsOnlyForWhatIsStillComing() {
        func route(bill: Bool, unavailable: Bool) -> SmartShiftScreenRoute {
            SmartShiftScreenRoute.resolve(
                jobsUnavailable: false, jobsLoading: false, hasJob: true, pass: bill ? .answered : .missing,
                billUnavailable: unavailable)
        }
        #expect(route(bill: false, unavailable: false) == .loading)
        #expect(route(bill: false, unavailable: true) == .noResponse)
        #expect(route(bill: true, unavailable: true) == .page)
        #expect(SmartShiftScreenRoute.resolve(
            jobsUnavailable: true, jobsLoading: true, hasJob: false, pass: .missing,
            billUnavailable: true)
            == .jobsUnavailable)
        #expect(SmartShiftScreenRoute.resolve(
            jobsUnavailable: false, jobsLoading: true, hasJob: false, pass: .missing,
            billUnavailable: true)
            == .loading)
        #expect(SmartShiftScreenRoute.resolve(
            jobsUnavailable: false, jobsLoading: false, hasJob: false, pass: .missing,
            billUnavailable: true)
            == .noJobs)
    }

    /// A job still waiting for its answer shows the same loading page as jobs or a bill on their way, so the page
    /// keeps its place (and its clock) from the first wait to the answer.
    @Test func aPassStillWaitingForItsAnswerIsTheSameLoadingPage() {
        #expect(SmartShiftScreenRoute.resolve(
            jobsUnavailable: false, jobsLoading: false, hasJob: true, pass: .waiting,
            billUnavailable: false) == .loading)
        #expect(SmartShiftScreenRoute.resolve(
            jobsUnavailable: false, jobsLoading: false, hasJob: true, pass: .answered,
            billUnavailable: false) == .page)
    }
}

struct SmartShiftLoadingStoryTests {
    let start = Date(timeIntervalSinceReferenceDate: 1000)

    @Test func fastAnswerCancelsPlaceholder() async {
        let wait = Task { await SmartShiftLoadingStory.waitForPlaceholder() }
        wait.cancel()
        #expect(await wait.value == false)
    }

    @Test func sustainedWaitShowsPlaceholderAfterGracePeriod() async {
        let start = ContinuousClock.now
        #expect(await SmartShiftLoadingStory.waitForPlaceholder())
        #expect(start.duration(to: .now) >= .milliseconds(250))
    }

    @Test func theStorySaysWhatItIsDoingThenThatItIsSlow() {
        let early = SmartShiftLoadingStory(since: start, now: start.addingTimeInterval(1))
        #expect(!early.isSlow)
        #expect(HomeCard.smartShift.storyLines.contains(early.line))
        #expect(early.hint == nil)

        let late = SmartShiftLoadingStory(since: start, now: start.addingTimeInterval(10))
        #expect(late.isSlow)
        #expect(late.line == HomeLoadingPresentation.slowLine)
        #expect(late.hint == HomeLoadingPresentation.retryHint)
    }

    @Test func theLinesTakeTurns() {
        let lines = stride(from: 0.0, to: 9.0, by: 1.0).map {
            SmartShiftLoadingStory(since: start, now: start.addingTimeInterval($0)).line
        }
        #expect(Set(lines) == Set(HomeCard.smartShift.storyLines))
    }
}
