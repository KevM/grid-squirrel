import { planLaterCharges } from './later-charges';
import { sizeCharge } from './charge-sizing';
import { compareSplitCharge } from './split-charge';
import { chargePercentages, extendSlowRecovery, firstChargeRequirements } from './first-charge';
import type { PlannedChargeSessionDTO, VehicleChargePlanDTO } from '../contracts/forecast';
import { buildAvailability } from './availability';
import type { Scenario } from './timeline-alternatives';
import { replayScenario } from './replay-scenario';
import { jobRules } from '@/lib/job-rules';
import { CROSSOVER_MI_PER_KWH } from '@/features/load-planning/domain/efficiency-units';
import { Temporal } from '@js-temporal/polyfill';
import { resolveCarDrivingSettings } from '@/features/load-planning/domain/driving-settings';
import type { SiteLoadProfile } from '@/features/load-planning/domain/jobs';
import type {
    SmartShiftLoadTimingDTO,
    SmartShiftPlanningContextDTO,
} from '@/features/load-planning/contracts';
import type { SolarForecastIntervalDTO } from '@/features/solar/contracts/forecast';
import type { TimelineTrace } from './timeline-projection';
import type { DrivingAdjustments } from './driving-temperature';
import type { TripForecast } from '../contracts/calendar';
import type { VehicleCurrentSoc } from '../contracts/vehicle';

import { roundOne } from './planning-units';
import { extendTariffTimeline, projectPeriodBanks } from './export-banks';
import {
    batteryAtTime, buildDailyDemands, collectConsumptionEvents,
    findFirstDeadline,
} from './driving-demand';
import { formatChargeSession } from './charge-windows';

// Rolling charge optimizer for one EV job over a 10-day calendar lookahead.
// Outputs per-charge and per-day totals only (never per-trip distances, addresses, or
// coordinates) so headless surfaces (Bill Outlook, notifications, TRMNL, MCP) stay compliant
// with DPLA Attachment 6 §2.4.

const LEVEL1_POWER_KW = jobRules.power(1);
const LEVEL2_POWER_KW = jobRules.power(2);

function formatShortDay(isoDate: string, timeZone: string): string {
    const [year, month, day] = isoDate.split('-').map(Number);
    const zdt = Temporal.PlainDate.from({ year, month, day }).toZonedDateTime({
        timeZone,
        plainTime: Temporal.PlainTime.from('12:00:00'),
    });
    return new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' }).format(new Date(zdt.epochMilliseconds));
}

function formatClock(epochSec: number, timeZone: string): string {
    return new Intl.DateTimeFormat('en-US', {
        timeZone,
        hour: 'numeric',
        minute: '2-digit',
    }).format(new Date(epochSec * 1000));
}

/**
 * Compares a single top-up with a split, then rolls forward through the remaining demand for
 * a single EV job over the rolling 10-day forecast.
 */
export function planVehicleCharges(params: {
    car: SiteLoadProfile;
    estimatedSoc: VehicleCurrentSoc;
    trips: readonly TripForecast[];
    visibleSubscriptionIds?: ReadonlySet<string>;
    unavailableUntil?: Date;
    tariffVersions?: ReadonlyMap<string, number | undefined>;
    timing: SmartShiftLoadTimingDTO | null;
    context: SmartShiftPlanningContextDTO | null;
    intervals: readonly SolarForecastIntervalDTO[] | null;
    now: Date;
    billingCycleEndSec: number;
    timeZone: string;
    adjustments?: DrivingAdjustments;
    trace?: TimelineTrace;
    scenario?: Scenario;
    /** Optional mutable ref carrying remaining site export-cushion banks across multiple cars. */
    sharedBanksRef?: { current: Map<string, number> | null };
    /** Latest confirmed non-drift anchor so mid-trip corrections survive intervening baseline drift. */
    confirmedAnchor?: { recordedAt: string; source?: string } | null;
}): VehicleChargePlanDTO {
    const settings = params.car.carSettings!;
    const driving = resolveCarDrivingSettings(settings);
    // Candidate sessions are rounded for the wire. Retain exact gains for
    // the chosen objects only when the caller requested an event trace.
    function buildChargeSessionDTO(window: Parameters<typeof formatChargeSession>[0]) {
        const session = formatChargeSession(window);
        params.trace?.gains.set(session, window.wallKwh * driving.chargingEfficiency);
        return session;
    }
    const basePlan: Omit<VehicleChargePlanDTO, 'status' | 'mode' | 'avoidedChargeNote' | 'charge1' | 'charge2' | 'dailyTotals' | 'total10DayWallKwh' | 'coveredDays'> = {
        vehicleJobId: params.car.id,
        vehicleName: params.car.name,
        capacityKwh: settings.capacityKwh,
        targetStateOfCharge: settings.targetStateOfCharge,
        comfortFloorPct: driving.comfortFloorPct,
        estimatedSoc: params.estimatedSoc,
    };

    const nowInstant = Temporal.Instant.fromEpochMilliseconds(params.now.getTime());
    const nowSec = Math.floor(params.now.getTime() / 1000);
    const isDirectMeasurement = (source?: string) =>
        source !== 'estimated_drift' && source !== 'detected_charge';
    const confirmedAnchorMs = (() => {
        if (params.confirmedAnchor && isDirectMeasurement(params.confirmedAnchor.source ?? 'manual')) {
            return Date.parse(params.confirmedAnchor.recordedAt);
        }
        if (isDirectMeasurement(params.estimatedSoc.source)) {
            return Date.parse(params.estimatedSoc.recordedAt);
        }
        return Number.NaN;
    })();
    const { coverage, planningDemands: demands, dailyTotals, temperatureExtras, temperatureAdjusted } = buildDailyDemands({
        now: nowInstant,
        timeZone: params.timeZone,
        trips: params.trips,
        visibleSubscriptionIds: params.visibleSubscriptionIds,
        vehicleJobId: params.car.id,
        efficiencyMiPerKwh: driving.efficiencyMiPerKwh ?? CROSSOVER_MI_PER_KWH,
        chargingEfficiency: driving.chargingEfficiency,
        dailyBaselineMiles: driving.dailyBaselineMiles,
        confirmedAnchorMs,
        adjustments: params.adjustments,
        trace: params.trace,
    });

    if (temperatureAdjusted) basePlan.temperatureAdjusted = true;
    if (params.trace) {
        params.trace.expectedKwh = demands.reduce((sum, demand) => sum + demand.totalBatteryKwh, 0);
    }
    const total10DayWallKwh = roundOne(demands.reduce((sum, d) => sum + d.totalWallKwh, 0));

    const currentBatteryKwh = (params.estimatedSoc.socPct / 100) * settings.capacityKwh;
    const floorKwh = (driving.comfortFloorPct / 100) * settings.capacityKwh;
    const targetKwh = (settings.targetStateOfCharge / 100) * settings.capacityKwh;

    // Only this projection supplies calendar labels. Internal block indices can
    // fall on a private appointment date, including in two-charge plans.
    const coverageDays = (addedKwh: number) =>
        findFirstDeadline(coverage, 0, currentBatteryKwh + addedKwh, floorKwh) ?? coverage.length;
    const coveredThrough = (addedKwh: number) => coverage[Math.max(0, coverageDays(addedKwh) - 1)].date;
    const coveredDays = coverageDays(0);
    const d1Index = params.estimatedSoc.socPct < driving.comfortFloorPct
        ? 0
        : findFirstDeadline(demands, 0, currentBatteryKwh, floorKwh);

    if (d1Index === null) {
        return {
            ...basePlan,
            status: total10DayWallKwh > 0 ? 'covered' : 'no_driving',
            mode: null,
            avoidedChargeNote: null,
            total10DayWallKwh,
            coveredDays,
            dailyTotals,
            charge1: null,
            charge2: null,
        };
    }

    if (!params.timing || !params.timing.hasTariff || params.timing.tariffTimeline.length === 0) {
        return {
            ...basePlan,
            status: 'missing_tariff',
            mode: null,
            avoidedChargeNote: null,
            total10DayWallKwh,
            coveredDays,
            dailyTotals,
            charge1: null,
            charge2: null,
        };
    }

    const horizonEndSec = demands[demands.length - 1].dayEndSec;
    const timeline = extendTariffTimeline(params.timing.tariffTimeline, horizonEndSec);
    const initialBanks = params.sharedBanksRef?.current
        ? new Map(params.sharedBanksRef.current)
        : projectPeriodBanks({
            timing: params.timing,
            timeline,
            context: params.context,
            intervals: params.intervals,
            nowSec,
            billingCycleEndSec: params.billingCycleEndSec,
            timeZone: params.timeZone,
        });
    const commitBanks = (remaining: Map<string, number>) => {
        if (params.sharedBanksRef) {
            params.sharedBanksRef.current = new Map(remaining);
        }
    };
    const powerKw = settings.chargingLevel === 'level1' ? LEVEL1_POWER_KW : LEVEL2_POWER_KW;
    const { unavailable, revision } = buildAvailability({
        vehicleJobId: params.car.id,
        trips: params.trips,
        now: params.now,
        today: nowInstant.toZonedDateTimeISO(params.timeZone).toPlainDate(),
        unavailableUntil: params.unavailableUntil,
        chargingLevel: settings.chargingLevel,
        driving,
        tariffVersions: params.tariffVersions,
        temperatureExtras,
        timeline,
        horizonEndSec,
        trace: params.trace,
    });
    basePlan.availabilityRevision = revision;
    // Every candidate uses the same ordered driving events, including edited sessions.
    const events = collectConsumptionEvents(demands);

    const scenario = params.scenario;
    if (scenario && params.trace && scenario.edits.length) {
        const { sessions, banks } = replayScenario({
            scenario, trace: params.trace, nowSec, events, currentBatteryKwh, initialBanks, powerKw,
            timeline, billingCycleEndSec: params.billingCycleEndSec, capacityKwh: settings.capacityKwh,
            chargingEfficiency: driving.chargingEfficiency, coveredThrough,
        });
        commitBanks(banks);
        return {
            ...basePlan,
            dailyTotals,
            total10DayWallKwh,
            coveredDays,
            status: 'planned',
            mode: sessions.length > 1 ? 'two_charges' : sessions.length ? 'single_big_charge' : null,
            charge1: sessions[0] ?? null,
            charge2: sessions[1] ?? null,
            additionalCharges: sessions.slice(2),
            needsChargingStop: scenario.sessions.some((s) => s.charge.needsChargingStop),
            avoidedChargeNote: null,
        };
    }

    const {
        recovering, emptyRecovery, d1DeadlineSec, batteryBeforeD1, minNeededForD1Battery,
        maxAddToFullBeforeD1, desiredKwh,
    } = firstChargeRequirements({
        demands, d1Index, nowSec, unavailable, currentBatteryKwh, floorKwh, targetKwh, powerKw,
        capacityKwh: settings.capacityKwh, chargingEfficiency: driving.chargingEfficiency,
    });

    // Keep unrounded battery energy and the remaining export banks between windows.
    // A later charge may use only headroom created by driving before its start.
    const rollForward = (
        prefix: PlannedChargeSessionDTO[], added: number, balance: Map<string, number>, earliest: number,
    ): VehicleChargePlanDTO => {
        const { sessions, banks, needsChargingStop } = planLaterCharges({
            demands, events, unavailable, timeline, initialBanks, nowSec, currentBatteryKwh,
            floorKwh, targetKwh, powerKw, recovering, emptyRecovery, d1DeadlineSec,
            buildChargeSessionDTO, coveredThrough, billingCycleEndSec: params.billingCycleEndSec,
            capacityKwh: settings.capacityKwh, chargingEfficiency: driving.chargingEfficiency,
            slow: settings.chargingLevel === 'level1',
        }, prefix, added, balance, earliest);
        commitBanks(banks);
        return {
            ...basePlan, total10DayWallKwh, coveredDays, dailyTotals,
            status: sessions.length === 0 ? 'exceeds_capacity' : 'planned',
            mode: sessions.length > 1 ? 'two_charges' : sessions.length ? 'single_big_charge' : null,
            avoidedChargeNote: null, charge1: sessions[0] ?? null, charge2: sessions[1] ?? null,
            ...(sessions.length > 2 ? { additionalCharges: sessions.slice(2) } : {}),
            ...(needsChargingStop ? { needsChargingStop } : {}),
        };
    };
    if (minNeededForD1Battery > maxAddToFullBeforeD1 + 1e-6) {
        return rollForward([], 0, initialBanks, nowSec);
    }
    const first = sizeCharge({
        events, initialBatteryKwh: currentBatteryKwh, batteryBeforeDeadline: batteryBeforeD1,
        capacityKwh: settings.capacityKwh, targetKwh, minimumKwh: minNeededForD1Battery,
        desiredKwh,
        chargingEfficiency: driving.chargingEfficiency, earliestStartSec: nowSec, deadlineSec: d1DeadlineSec,
        powerKw, timeline, initialBanks, billingCycleEndSec: params.billingCycleEndSec,
        awayIntervals: unavailable, resize: { kind: 'first' },
    });
    if (!first) {
        return {
            ...basePlan,
            status: 'insufficient_time',
            mode: null,
            avoidedChargeNote: null,
            total10DayWallKwh,
            coveredDays,
            dailyTotals,
            charge1: null,
            charge2: null,
        };
    }
    const {
        window: bigWindow, batteryKwh: bigAddBatteryKwh, wallKwh: bigWallKwh,
        earliestStartSec: charge1EarliestSec, atStart: batteryAtCharge1Start,
    } = first;
    if (recovering && settings.chargingLevel === 'level1') {
        const extension = extendSlowRecovery({
            first, tomorrow: demands[1], minNeededForD1Battery, powerKw, targetKwh, unavailable,
            chargingEfficiency: driving.chargingEfficiency, timeline, initialBanks,
            billingCycleEndSec: params.billingCycleEndSec,
        });
        if (extension) {
            const { window, needed, wallKwh } = extension;
            const charge = buildChargeSessionDTO({
                result: { best: window, baseline: window }, deadlineSec: window.endSec, wallKwh,
                fromSocPct: 100 * batteryAtCharge1Start / settings.capacityKwh,
                toSocPct: 100 * (batteryAtCharge1Start + needed) / settings.capacityKwh,
                coveredThroughDate: coveredThrough(needed),
            });
            return rollForward([charge], needed, window.remainingBanks, window.endSec);
        }
    }

    const { bestSplit, avoidedMidWeekCandidate } = compareSplitCharge({
        demands, events, nowSec, currentBatteryKwh,
        floorKwh, targetKwh, horizonEndSec, unavailable,
        timeline, initialBanks, powerKw, d1Index,
        d1DeadlineSec, charge1EarliestSec, batteryBeforeD1, maxAddToFullBeforeD1,
        bigAddBatteryKwh, bigWallKwh, bigWindow,
        capacityKwh: settings.capacityKwh,
        chargingEfficiency: driving.chargingEfficiency,
        billingCycleEndSec: params.billingCycleEndSec,
    });

    if (bestSplit) {
        const batteryAtSmall1Start = batteryAtTime(events, currentBatteryKwh, bestSplit.small1Window.best.startSec);
        const batteryAtSmall2Start = batteryAtTime(
            events,
            currentBatteryKwh + bestSplit.small1BatteryKwh,
            bestSplit.small2Window.best.startSec,
        );
        const charge1CoveredThrough = coveredThrough(bestSplit.small1BatteryKwh);
        const charge2CoveredThrough = coveredThrough(bestSplit.small1BatteryKwh + bestSplit.small2BatteryKwh);
        return rollForward([
            buildChargeSessionDTO({
                result: bestSplit.small1Window,
                deadlineSec: d1DeadlineSec,
                wallKwh: bestSplit.small1WallKwh,
                ...chargePercentages(batteryAtSmall1Start, bestSplit.small1BatteryKwh, settings.capacityKwh),
                coveredThroughDate: charge1CoveredThrough,
            }),
            buildChargeSessionDTO({
                result: bestSplit.small2Window,
                deadlineSec: bestSplit.small2DeadlineSec,
                wallKwh: bestSplit.small2WallKwh,
                ...chargePercentages(batteryAtSmall2Start, bestSplit.small2BatteryKwh, settings.capacityKwh),
                coveredThroughDate: charge2CoveredThrough,
            }),
        ], bestSplit.small1BatteryKwh + bestSplit.small2BatteryKwh,
            bestSplit.small2Window.best.remainingBanks, bestSplit.small2Window.best.endSec);
    }

    const coveredDate = coveredThrough(bigAddBatteryKwh);
    const fullCharge = buildChargeSessionDTO({
        result: bigWindow, deadlineSec: d1DeadlineSec, wallKwh: bigWallKwh,
        ...chargePercentages(batteryAtCharge1Start, bigAddBatteryKwh, settings.capacityKwh),
        coveredThroughDate: coveredDate,
    });
    const d2BigIndex = findFirstDeadline(demands, 0, currentBatteryKwh + bigAddBatteryKwh, floorKwh);
    if (d2BigIndex !== null && d2BigIndex > d1Index) {
        return rollForward([fullCharge], bigAddBatteryKwh, bigWindow.best.remainingBanks, bigWindow.best.endSec);
    }

    let avoidedNote: string | null = null;
    if (avoidedMidWeekCandidate) {
        const startDay = formatShortDay(
            Temporal.Instant.fromEpochMilliseconds(bigWindow.best.startSec * 1000)
                .toZonedDateTimeISO(params.timeZone)
                .toPlainDate()
                .toString(),
            params.timeZone,
        );
        const coveredDay = formatShortDay(coveredDate, params.timeZone);
        avoidedNote = `Charging to ${fullCharge.toSocPct}% ${startDay} covers through ${coveredDay}, avoiding a mid-week charge at ${formatClock(avoidedMidWeekCandidate.small2Window.best.startSec, params.timeZone)}.`;
    }
    commitBanks(bigWindow.best.remainingBanks);
    return {
        ...basePlan,
        status: 'planned',
        mode: 'single_big_charge',
        avoidedChargeNote: avoidedNote,
        total10DayWallKwh,
        coveredDays,
        dailyTotals,
        charge1: fullCharge,
        charge2: null,
    };
}
