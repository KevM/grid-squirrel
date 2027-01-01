import { maxContiguousHomeDurationSec, MIN_CHARGE_SECONDS, overlapsAway } from './home-windows';
import type { PlannedChargeSessionDTO, VehicleChargePlanDTO } from '../contracts/forecast';
import { buildAvailability } from './availability';
import type { Scenario } from './timeline-alternatives';
import { replayScenario } from './replay-scenario';
import { jobRules } from '@/lib/job-rules';
import { CROSSOVER_MI_PER_KWH } from '@/features/load-planning/domain/efficiency-units';
import { Temporal } from '@js-temporal/polyfill';
import { resolveCarDrivingSettings, type SiteLoadProfile } from '@/features/load-planning/domain/jobs';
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
    batteryAtTime, buildDailyDemands, collectConsumptionEvents, earliestStartWithHeadroomSec,
    findFirstDeadline, type DayDemand,
} from './driving-demand';
import {
    findBestWindow, formatChargeSession, scoreWindow,
    maxWallForHomeDuration as wallCapacity,
    type ScoredWindow,
} from './charge-windows';

// Rolling charge optimizer for one EV job over a 10-day calendar lookahead.
// Outputs per-charge and per-day totals only (never per-trip distances, addresses, or
// coordinates) so headless surfaces (Bill Outlook, notifications, TRMNL, MCP) stay compliant
// with DPLA Attachment 6 §2.4.

const LEVEL1_POWER_KW = jobRules.power(1);
const LEVEL2_POWER_KW = jobRules.power(2);
/** Extra battery buffer added above the strict D1 reserve requirement when splitting an urgent charge. */
const URGENT_CHARGE_MARGIN_FRACTION = 0.05;
/** Minimum battery kWh deferred to Charge 2 for an urgent split to be worth evaluating. */
const MIN_SPLIT_REMAINING_BATTERY_KWH = 1.0;
/**
 * Minimum savings (in tariff currency) for the same total energy required to split a pre-D1 charge
 * into an urgent top-up plus a later cheaper session, preventing extra plug-ins for tiny savings.
 */
const MIN_SPLIT_SAVINGS = 0.5;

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
    const maxWallForHomeDuration = (homeSec: number) => wallCapacity(homeSec, powerKw);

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

    // 1. Evaluate a full top-up up to targetStateOfCharge before D1.
    const recovering = d1Index === 0 && demands[0].tripCount === 0 && currentBatteryKwh < floorKwh;
    const emptyRecovery = recovering && demands[0].totalBatteryKwh === 0;
    let d1DeadlineSec = demands[d1Index].firstDepartureSec;
    if (emptyRecovery) {
        // Only days without driving can wait for a distant trip.
        const nextTripDay = demands.find((d, idx) => idx > 0 && d.tripCount > 0);
        d1DeadlineSec = nextTripDay?.firstDepartureSec ?? demands[0].dayEndSec + 8 * 3600;
    } else if (recovering) {
        // Keep today's mileage deadline whenever possible. A late start may
        // need overnight charging, bounded by tomorrow's first driving need.
        const needed = floorKwh + demands[0].totalBatteryKwh - currentBatteryKwh;
        const canRecoverBy = (end: number) => maxWallForHomeDuration(
            maxContiguousHomeDurationSec(nowSec, end, unavailable),
        ) * driving.chargingEfficiency >= needed - 1e-6;
        if (!canRecoverBy(d1DeadlineSec)) {
            d1DeadlineSec = canRecoverBy(demands[0].dayEndSec) ? demands[0].dayEndSec
                : Math.min(demands[1].firstDepartureSec, demands[0].dayEndSec + 8 * 3600);
        }
    }
    const batteryBeforeD1 = currentBatteryKwh - demands.slice(0, d1Index).reduce((s, d) => s + d.totalBatteryKwh, 0);
    const minNeededForD1Battery = Math.max(0, floorKwh - (batteryBeforeD1 - demands[d1Index].totalBatteryKwh));
    const maxAddToFullBeforeD1 = Math.max(0, settings.capacityKwh - Math.max(0, batteryBeforeD1));
    // Keep unrounded battery energy and the remaining export banks between windows.
    // A later charge may use only headroom created by driving before its start.
    const rollForward = (
        sessions: PlannedChargeSessionDTO[], added: number, banks: Map<string, number>, earliest: number,
    ): VehicleChargePlanDTO => {
        // Use the same deadline for allocating energy and validating the result.
        const firstDrive = demands.find(day => day.tripCount > 0 || day.totalBatteryKwh > 0);
        const firstTripSec = firstDrive?.tripCount ? firstDrive.firstDepartureSec : nowSec;
        const reserveDeadline = recovering ? d1DeadlineSec : firstTripSec;
        const earlierDeadline = (day: DayDemand) => Math.max(day.firstDepartureSec, reserveDeadline);
        let needsChargingStop = false;
        let previous = -1;
        while (true) {
            const available = currentBatteryKwh + added;
            const index = findFirstDeadline(demands, 0, available, floorKwh);
            if (index === null || index <= previous) break;
            previous = index;
            const block = demands[index];
            const before = available - demands.slice(0, index).reduce((sum, day) => sum + day.totalBatteryKwh, 0);
            const headroom = Math.max(0, settings.capacityKwh - before);
            const required = floorKwh + block.totalBatteryKwh - before;
            needsChargingStop = required > headroom + 1e-6;
            if (headroom < 1e-6) break;
            const minimum = Math.min(required, headroom);
            const desired = Math.min(headroom, Math.max(minimum, targetKwh - before));
            const ceiling = Math.min(settings.capacityKwh, Math.max(targetKwh, before + desired));
            const deadlineSec = block.firstDepartureSec;
            const fit = (amount: number) => {
                const start = earliestStartWithHeadroomSec(events, earliest, available, amount, ceiling);
                const gap = maxContiguousHomeDurationSec(start, deadlineSec, unavailable);
                const room = Math.max(0, ceiling - batteryAtTime(events, available, start));
                const wall = Math.min(room / driving.chargingEfficiency, maxWallForHomeDuration(gap));
                return { start, wall };
            };
            let slot = fit(desired);
            if (slot.wall * driving.chargingEfficiency < minimum - 1e-6) slot = fit(minimum);
            const wallKwh = Math.min(desired / driving.chargingEfficiency, slot.wall);
            const short = wallKwh * driving.chargingEfficiency < minimum - 1e-6;
            const slow = settings.chargingLevel === 'level1';

            // Work backwards from departure. The cumulative charge before any
            // boundary must fit even if all later charging is still outstanding.
            const homeSlots = (startAt: number, alreadyAdded: number) => {
                const boundaries = new Set([startAt, deadlineSec]);
                const rescheduling = startAt < earliest;
                const earlierDays = demands.slice(0, index);
                if (rescheduling) {
                    for (const day of earlierDays) boundaries.add(earlierDeadline(day));
                }
                for (const event of events) boundaries.add(event.atSec);
                for (const away of unavailable) {
                    boundaries.add(away.startSec);
                    boundaries.add(away.endSec);
                }
                const times = [...boundaries].filter(t => t >= startAt && t <= deadlineSec).sort((a, b) => a - b);
                const windows = [];
                let remaining = minimum + added - alreadyAdded;
                for (let i = times.length - 1; i > 0 && remaining > 1e-6; i--) {
                    const start = times[i - 1];
                    const end = times[i];
                    if (overlapsAway(start, end, unavailable)) continue;
                    // Do not clamp the uncharged projection to zero here. Earlier
                    // sessions still have to supply intervening driving energy.
                    const used = events.reduce((sum, ev) => ev.atSec <= start ? sum + ev.batteryKwh : sum, 0);
                    const room = settings.capacityKwh - currentBatteryKwh - alreadyAdded + used;
                    remaining = Math.min(remaining, room);
                    // Reserve enough of the total for earlier departures.
                    const reserve = rescheduling && start >= reserveDeadline ? Math.max(0, earlierDays.reduce(
                        (sum, day) => earlierDeadline(day) <= start ? sum + day.totalBatteryKwh : sum,
                        floorKwh - currentBatteryKwh,
                    )) : 0;
                    const wall = Math.min((remaining - reserve) / driving.chargingEfficiency, maxWallForHomeDuration(end - start));
                    if (wall <= 0) continue;
                    windows.unshift({ start, end, wallKwh: wall });
                    remaining -= wall * driving.chargingEfficiency;
                }
                return windows;
            };

            const slots = short ? homeSlots(earliest, added) : [{ start: slot.start, end: deadlineSec, wallKwh }];
            const price = (windows: typeof slots, prior: number, balance: Map<string, number>) => {
                const charges: PlannedChargeSessionDTO[] = [];
                let meetsDeadlines = true;
                const dependent: PlannedChargeSessionDTO[] = [];
                for (const window of windows) {
                    const result = findBestWindow({
                        earliestStartSec: window.start, deadlineSec: window.end, wallKwh: window.wallKwh,
                        powerKw, timeline, initialBanks: balance,
                        billingCycleEndSec: params.billingCycleEndSec, awayIntervals: unavailable,
                    });
                    if (!result) continue;
                    const atStart = batteryAtTime(events, currentBatteryKwh + prior, result.best.startSec);
                    const gain = window.wallKwh * driving.chargingEfficiency;
                    const due = findFirstDeadline(demands, 0, currentBatteryKwh + prior, floorKwh);
                    if (due !== null && due < index && earlierDeadline(demands[due]) < result.best.endSec) {
                        meetsDeadlines = false;
                    }
                    prior += gain;
                    balance = result.best.remainingBanks;
                    const session = buildChargeSessionDTO({
                        result, deadlineSec: window.end, wallKwh: window.wallKwh,
                        fromSocPct: 100 * atStart / settings.capacityKwh,
                        toSocPct: Math.min(100, 100 * (atStart + gain) / settings.capacityKwh),
                        coveredThroughDate: coveredThrough(prior),
                    });
                    if (due === index) dependent.push(session);
                    charges.push(session);
                }
                return { charges, prior, balance, meetsDeadlines, dependent };
            };
            let priced = price(slots, added, banks);
            // A later drive may require charging earlier than the cheapest first session.
            // Reprice from the original banks and keep the replacement only if it
            // improves departure energy without missing any earlier deadline.
            if (short && sessions.length > 0
                && priced.prior < added + minimum - 1e-6) {
                const alternative = price(homeSlots(nowSec, 0), 0, initialBanks);
                // If both plans fall short, keep the recovery energy before the first
                // trip. A plan covering every deadline may move surplus energy later.
                const stillShort = alternative.prior + 1e-6 < added + required;
                const firstTrip = stillShort && recovering && !emptyRecovery
                    ? demands.slice(0, index).find(day => day.tripCount > 0) : undefined;
                const beforeTrip = (charges: PlannedChargeSessionDTO[]) => charges.reduce((sum, charge) =>
                    firstTrip && Date.parse(charge.endAt) <= firstTrip.firstDepartureSec * 1000
                        ? sum + charge.wallKwh : sum, 0);
                const preservesRecovery = !firstTrip || beforeTrip(alternative.charges) + 1e-6 >= beforeTrip(sessions);
                if (alternative.meetsDeadlines && preservesRecovery && alternative.prior > priced.prior + 1e-6) {
                    sessions = [];
                    priced = alternative;
                }
            }
            if ((slow || short) && priced.prior + 1e-6 < added + required) needsChargingStop = true;
            if (needsChargingStop) {
                for (const session of priced.dependent) session.needsChargingStop = true;
            }
            sessions.push(...priced.charges);
            added = priced.prior;
            banks = priced.balance;
            const last = priced.charges.at(-1);
            if (!last) break;
            earliest = Date.parse(last.endAt) / 1000;
            // An unknown public charge cannot be priced or credited to the home.
            if (needsChargingStop) break;
        }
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
    // Size Charge 1 against the battery level approaching D1 (not a tiny same-day top-up when
    // D1 is days away), so the planner waits until the car actually has meaningful headroom
    // instead of nagging to plug in tonight for a 10% top-up.
    const desiredTargetBeforeD1 = Math.max(0, targetKwh - Math.max(0, batteryBeforeD1));
    let bigAddBatteryKwh = Math.min(
        maxAddToFullBeforeD1,
        Math.max(minNeededForD1Battery, desiredTargetBeforeD1),
    );
    let bigWallKwh = bigAddBatteryKwh / driving.chargingEfficiency;

    const charge1HeadroomCeiling = Math.min(
        settings.capacityKwh,
        Math.max(targetKwh, Math.max(0, batteryBeforeD1) + bigAddBatteryKwh),
    );
    let charge1EarliestSec = earliestStartWithHeadroomSec(
        events,
        nowSec,
        currentBatteryKwh,
        bigAddBatteryKwh,
        charge1HeadroomCeiling,
    );
    let maxFeasibleWallKwhBeforeD1 = maxWallForHomeDuration(
        maxContiguousHomeDurationSec(charge1EarliestSec, d1DeadlineSec, unavailable),
    );
    const minNeededWallForD1 = minNeededForD1Battery / driving.chargingEfficiency;
    if (bigWallKwh > maxFeasibleWallKwhBeforeD1) {
        if (maxFeasibleWallKwhBeforeD1 < minNeededWallForD1 - 1e-6) {
            const minHeadroomCeiling = Math.min(
                settings.capacityKwh,
                Math.max(targetKwh, Math.max(0, batteryBeforeD1) + minNeededForD1Battery),
            );
            const minEarliestSec = earliestStartWithHeadroomSec(
                events,
                nowSec,
                currentBatteryKwh,
                minNeededForD1Battery,
                minHeadroomCeiling,
            );
            if (minEarliestSec < charge1EarliestSec) {
                const retryMaxWall = maxWallForHomeDuration(
                    maxContiguousHomeDurationSec(minEarliestSec, d1DeadlineSec, unavailable),
                );
                if (retryMaxWall >= minNeededWallForD1 - 1e-6) {
                    const headroomAtRetry = Math.max(
                        minNeededForD1Battery,
                        minHeadroomCeiling - batteryAtTime(events, currentBatteryKwh, minEarliestSec),
                    );
                    charge1EarliestSec = minEarliestSec;
                    maxFeasibleWallKwhBeforeD1 = Math.min(
                        retryMaxWall,
                        headroomAtRetry / driving.chargingEfficiency,
                    );
                }
            }
        }
        if (maxFeasibleWallKwhBeforeD1 >= minNeededWallForD1 - 1e-6 && maxFeasibleWallKwhBeforeD1 > 0.1) {
            bigWallKwh = maxFeasibleWallKwhBeforeD1;
            bigAddBatteryKwh = bigWallKwh * driving.chargingEfficiency;
        } else {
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
    }

    let bigWindow = findBestWindow({
        earliestStartSec: charge1EarliestSec,
        deadlineSec: d1DeadlineSec,
        wallKwh: bigWallKwh,
        powerKw,
        timeline,
        initialBanks,
        billingCycleEndSec: params.billingCycleEndSec,
        awayIntervals: unavailable,
    });
    if (!bigWindow) {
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

    // Account for driving that completes before Charge 1 starts so Charge 1 is sized and labeled
    // against the battery level when the car actually plugs in.
    let batteryAtCharge1Start = batteryAtTime(events, currentBatteryKwh, bigWindow.best.startSec);
    if (batteryAtCharge1Start < currentBatteryKwh - 0.1) {
        const desiredAtStart = Math.min(
            settings.capacityKwh - batteryAtCharge1Start,
            Math.max(minNeededForD1Battery, targetKwh - batteryAtCharge1Start),
        );
        const desiredWallAtStart = desiredAtStart / driving.chargingEfficiency;
        if (desiredWallAtStart > bigWallKwh + 0.1 && desiredWallAtStart <= maxFeasibleWallKwhBeforeD1) {
            const resized = findBestWindow({
                earliestStartSec: bigWindow.best.startSec,
                deadlineSec: d1DeadlineSec,
                wallKwh: desiredWallAtStart,
                powerKw,
                timeline,
                initialBanks,
                billingCycleEndSec: params.billingCycleEndSec,
                awayIntervals: unavailable,
            });
            if (resized) {
                bigWindow = resized;
                bigAddBatteryKwh = desiredAtStart;
                bigWallKwh = desiredWallAtStart;
                batteryAtCharge1Start = batteryAtTime(events, currentBatteryKwh, bigWindow.best.startSec);
            }
        }
    }
    // 8 AM is a proxy for usual driving, not a booked departure. Once tonight's
    // recovery is secured, keep the same plug-in going just long enough to cover
    // tomorrow's miles. Never delay the start or bridge an unpriced/away gap.
    const tomorrow = demands[1];
    if (recovering && settings.chargingLevel === 'level1' && tomorrow.tripCount === 0
        && bigWindow.best.endSec === tomorrow.firstDepartureSec) {
        const needed = minNeededForD1Battery + tomorrow.totalBatteryKwh;
        const wallKwh = needed / driving.chargingEfficiency;
        const startSec = bigWindow.best.startSec;
        const durationSec = Math.ceil(wallKwh / powerKw * 3600);
        const endSec = startSec + durationSec;
        if (needed > bigAddBatteryKwh + 1e-6 && batteryAtCharge1Start + needed <= targetKwh
            && endSec <= tomorrow.dayEndSec && !overlapsAway(startSec, endSec, unavailable)) {
            const extended = scoreWindow({
                startSec, durationSec, wallKwh, timeline, initialBanks,
                billingCycleEndSec: params.billingCycleEndSec,
            });
            if (extended) {
                const charge = buildChargeSessionDTO({
                    result: { best: extended, baseline: extended }, deadlineSec: endSec, wallKwh,
                    fromSocPct: 100 * batteryAtCharge1Start / settings.capacityKwh,
                    toSocPct: 100 * (batteryAtCharge1Start + needed) / settings.capacityKwh,
                    coveredThroughDate: coveredThrough(needed),
                });
                return rollForward([charge], needed, extended.remainingBanks, endSec);
            }
        }
    }

    const bigFromSocPct = Math.max(0, (batteryAtCharge1Start / settings.capacityKwh) * 100);
    const bigToSocPct = Math.min(100, bigFromSocPct + (bigAddBatteryKwh / settings.capacityKwh) * 100);

    // 2. Compare the full pre-D1 charge against an urgent split: a small Charge 1 covering D1
    // (plus a small margin, or any subsequent trips before a cheaper window) followed by Charge 2
    // up to target in the cheapest feasible window after the trip. Evaluated across all branches,
    // including when d2BigIndex is set and when the small charge alone covers all 10 days.
    interface SplitCandidate {
        small1BatteryKwh: number;
        small1WallKwh: number;
        small1Window: { best: ScoredWindow; baseline: ScoredWindow };
        small2BatteryKwh: number;
        small2WallKwh: number;
        small2Window: { best: ScoredWindow; baseline: ScoredWindow };
        small2DeadlineSec: number;
        splitSavings: number;
    }

    let bestSplit: SplitCandidate | null = null;
    let avoidedMidWeekCandidate: SplitCandidate | null = null;
    let prevMinNeeded = -1;

    // Determine the buy-rate range available before D1 so we keep today's single-charge behavior
    // whenever the full pre-D1 charge already fits inside a cheaper pre-D1 window (e.g. weekday
    // Off-Peak when On-Peak also occurs before D1) rather than splitting to chase a weekend rate.
    let minPreD1BuyRate = Infinity;
    let maxPreD1BuyRate = -Infinity;
    for (const seg of timeline) {
        if (seg.end <= charge1EarliestSec || seg.start >= d1DeadlineSec) continue;
        minPreD1BuyRate = Math.min(minPreD1BuyRate, seg.buyRate);
        maxPreD1BuyRate = Math.max(maxPreD1BuyRate, seg.buyRate);
    }
    const hasCheaperPreD1Window = Number.isFinite(minPreD1BuyRate)
        && Number.isFinite(maxPreD1BuyRate)
        && minPreD1BuyRate < maxPreD1BuyRate - 0.005;

    for (let coverIndex = d1Index; coverIndex < demands.length; coverIndex += 1) {
        let runningBattery = currentBatteryKwh;
        let minNeededThroughCover = 0;
        for (let i = 0; i <= coverIndex; i += 1) {
            runningBattery -= demands[i].totalBatteryKwh;
            if (runningBattery < floorKwh) {
                minNeededThroughCover = Math.max(minNeededThroughCover, floorKwh - runningBattery);
            }
        }
        if (Math.abs(minNeededThroughCover - prevMinNeeded) <= 1e-6) continue;
        prevMinNeeded = minNeededThroughCover;

        const small1BatteryKwh = Math.min(
            maxAddToFullBeforeD1,
            bigAddBatteryKwh,
            minNeededThroughCover + settings.capacityKwh * URGENT_CHARGE_MARGIN_FRACTION,
        );
        if (small1BatteryKwh <= 0 || bigAddBatteryKwh - small1BatteryKwh < MIN_SPLIT_REMAINING_BATTERY_KWH) {
            break;
        }

        const small1WallKwh = small1BatteryKwh / driving.chargingEfficiency;
        const small1HeadroomCeiling = Math.min(
            settings.capacityKwh,
            Math.max(targetKwh, Math.max(0, batteryBeforeD1) + small1BatteryKwh),
        );
        const small1EarliestSec = earliestStartWithHeadroomSec(
            events,
            nowSec,
            currentBatteryKwh,
            small1BatteryKwh,
            small1HeadroomCeiling,
        );
        const small1Window = findBestWindow({
            earliestStartSec: small1EarliestSec,
            deadlineSec: d1DeadlineSec,
            wallKwh: small1WallKwh,
            powerKw,
            timeline,
            initialBanks,
            billingCycleEndSec: params.billingCycleEndSec,
            awayIntervals: unavailable,
        });
        if (!small1Window) continue;

        const d2SmallIndex = findFirstDeadline(demands, 0, currentBatteryKwh + small1BatteryKwh, floorKwh);
        if (d2SmallIndex !== null && d2SmallIndex <= d1Index) continue;

        const small2DeadlineSec = d2SmallIndex !== null
            ? demands[d2SmallIndex].firstDepartureSec
            : horizonEndSec;
        const coverTripEndSec = demands[coverIndex].tripCount > 0 && demands[coverIndex].consumptionEvents.length > 0
            ? Math.max(...demands[coverIndex].consumptionEvents.map(ev => ev.atSec))
            : 0;
        const small2BaseEarliestSec = Math.max(nowSec, small1Window.best.endSec, coverTripEndSec);
        if (small2BaseEarliestSec >= small2DeadlineSec) continue;

        const batteryAfterCover = (currentBatteryKwh + small1BatteryKwh)
            - demands.slice(0, coverIndex + 1).reduce((s, d) => s + d.totalBatteryKwh, 0);
        const batteryAtD2Small = d2SmallIndex !== null
            ? (currentBatteryKwh + small1BatteryKwh)
                - demands.slice(0, d2SmallIndex).reduce((s, d) => s + d.totalBatteryKwh, 0)
            : null;
        const minNeededForD2Small = d2SmallIndex !== null && batteryAtD2Small !== null
            ? Math.max(0, floorKwh - (batteryAtD2Small - demands[d2SmallIndex].totalBatteryKwh))
            : 0;
        const maxAddForD2Small = d2SmallIndex !== null && batteryAtD2Small !== null
            ? Math.max(0, settings.capacityKwh - Math.max(0, batteryAtD2Small))
            : Math.max(0, settings.capacityKwh - Math.max(0, batteryAfterCover));
        if (minNeededForD2Small > maxAddForD2Small + 1e-6) continue;

        let small2BatteryKwh = Math.min(
            maxAddForD2Small,
            Math.max(minNeededForD2Small, Math.max(0, targetKwh - Math.max(0, batteryAfterCover))),
        );
        if (small2BatteryKwh <= 0.1) continue;
        let small2WallKwh = small2BatteryKwh / driving.chargingEfficiency;

        const small2HeadroomCeiling = Math.min(
            settings.capacityKwh,
            Math.max(targetKwh, Math.max(0, batteryAtD2Small ?? batteryAfterCover) + small2BatteryKwh),
        );
        let small2EarliestSec = earliestStartWithHeadroomSec(
            events,
            small2BaseEarliestSec,
            currentBatteryKwh + small1BatteryKwh,
            small2BatteryKwh,
            small2HeadroomCeiling,
        );
        let maxFeasibleWallForSmall2 = maxWallForHomeDuration(
            maxContiguousHomeDurationSec(small2EarliestSec, small2DeadlineSec, unavailable),
        );
        const minNeededWallForD2Small = minNeededForD2Small / driving.chargingEfficiency;
        if (small2WallKwh > maxFeasibleWallForSmall2) {
            if (maxFeasibleWallForSmall2 < minNeededWallForD2Small - 1e-6) {
                const minHeadroomCeilingSmall2 = Math.min(
                    settings.capacityKwh,
                    Math.max(targetKwh, Math.max(0, batteryAtD2Small ?? batteryAfterCover) + minNeededForD2Small),
                );
                const minEarliestSmall2 = earliestStartWithHeadroomSec(
                    events,
                    small2BaseEarliestSec,
                    currentBatteryKwh + small1BatteryKwh,
                    minNeededForD2Small,
                    minHeadroomCeilingSmall2,
                );
                if (minEarliestSmall2 < small2EarliestSec) {
                    const retryMaxWallSmall2 = maxWallForHomeDuration(
                        maxContiguousHomeDurationSec(minEarliestSmall2, small2DeadlineSec, unavailable),
                    );
                    if (retryMaxWallSmall2 >= minNeededWallForD2Small - 1e-6) {
                        const headroomAtRetrySmall2 = Math.max(
                            minNeededForD2Small,
                            minHeadroomCeilingSmall2
                                - batteryAtTime(events, currentBatteryKwh + small1BatteryKwh, minEarliestSmall2),
                        );
                        small2EarliestSec = minEarliestSmall2;
                        maxFeasibleWallForSmall2 = Math.min(
                            retryMaxWallSmall2,
                            headroomAtRetrySmall2 / driving.chargingEfficiency,
                        );
                    }
                }
            }
            if (maxFeasibleWallForSmall2 >= minNeededWallForD2Small - 1e-6 && maxFeasibleWallForSmall2 > 0.1) {
                small2WallKwh = maxFeasibleWallForSmall2;
                small2BatteryKwh = small2WallKwh * driving.chargingEfficiency;
            } else {
                continue;
            }
        }

        let small2Window = findBestWindow({
            earliestStartSec: small2EarliestSec,
            deadlineSec: small2DeadlineSec,
            wallKwh: small2WallKwh,
            powerKw,
            timeline,
            initialBanks: small1Window.best.remainingBanks,
            billingCycleEndSec: params.billingCycleEndSec,
            awayIntervals: unavailable,
        });
        if (!small2Window) continue;

        // Account for driving that completes after `coverIndex` but before Charge 2 starts so
        // Charge 2 still reaches the target when its cheapest window is later (e.g. Sunday).
        const batteryAtSmall2Start = batteryAtTime(
            events,
            currentBatteryKwh + small1BatteryKwh,
            small2Window.best.startSec,
        );
        if (batteryAtSmall2Start < batteryAfterCover - 0.1) {
            const desiredSmall2AtStart = Math.min(
                settings.capacityKwh - batteryAtSmall2Start,
                Math.max(minNeededForD2Small, targetKwh - batteryAtSmall2Start),
            );
            const desiredSmall2WallAtStart = desiredSmall2AtStart / driving.chargingEfficiency;
            if (desiredSmall2WallAtStart > small2WallKwh + 0.1) {
                const maxFeasibleAtStart = maxWallForHomeDuration(
                    maxContiguousHomeDurationSec(small2Window.best.startSec, small2DeadlineSec, unavailable),
                );
                const resizedWall = Math.min(desiredSmall2WallAtStart, maxFeasibleAtStart);
                if (resizedWall > small2WallKwh + 0.1) {
                    const resizedWindow = findBestWindow({
                        earliestStartSec: small2Window.best.startSec,
                        deadlineSec: small2DeadlineSec,
                        wallKwh: resizedWall,
                        powerKw,
                        timeline,
                        initialBanks: small1Window.best.remainingBanks,
                        billingCycleEndSec: params.billingCycleEndSec,
                        awayIntervals: unavailable,
                    });
                    if (resizedWindow) {
                        small2Window = resizedWindow;
                        small2WallKwh = resizedWall;
                        small2BatteryKwh = resizedWall * driving.chargingEfficiency;
                    }
                }
            }
        }

        // Compare for the same total energy: when Charge 2 adds more energy than `deltaWallKwh`
        // (e.g. replenishing the D1 trip to reach target), price that non-deferred extra energy in
        // Charge 2's window against `bigWindow.best.remainingBanks` so both plans deliver the same
        // total kWh and account for export-cushion depletion.
        const deltaWallKwh = bigWallKwh - small1WallKwh;
        const marginalBigCost = bigWindow.best.cost - small1Window.best.cost;
        let splitSavings = 0;
        if (deltaWallKwh > 1e-6) {
            if (small2WallKwh <= deltaWallKwh + 1e-6) {
                const comparableBigCost = marginalBigCost * (small2WallKwh / deltaWallKwh);
                splitSavings = comparableBigCost - small2Window.best.cost;
            } else {
                const extraWallKwh = small2WallKwh - deltaWallKwh;
                const extraDurationSec = Math.max(MIN_CHARGE_SECONDS, Math.round((extraWallKwh / powerKw) * 3600));
                const extraAtStart = scoreWindow({
                    startSec: small2Window.best.startSec,
                    wallKwh: extraWallKwh,
                    durationSec: extraDurationSec,
                    timeline,
                    initialBanks: bigWindow.best.remainingBanks,
                    billingCycleEndSec: params.billingCycleEndSec,
                });
                const extraAtEnd = scoreWindow({
                    startSec: Math.max(small2Window.best.startSec, small2Window.best.endSec - extraDurationSec),
                    wallKwh: extraWallKwh,
                    durationSec: extraDurationSec,
                    timeline,
                    initialBanks: bigWindow.best.remainingBanks,
                    billingCycleEndSec: params.billingCycleEndSec,
                });
                const extraCandidates = [extraAtStart, extraAtEnd].filter((w): w is ScoredWindow => w !== null);
                const extraCost = extraCandidates.length > 0
                    ? Math.min(...extraCandidates.map(w => w.cost))
                    : small2Window.best.cost * (extraWallKwh / small2WallKwh);
                splitSavings = (bigWindow.best.cost + extraCost) - (small1Window.best.cost + small2Window.best.cost);
            }
        }

        const candidate: SplitCandidate = {
            small1BatteryKwh,
            small1WallKwh,
            small1Window,
            small2BatteryKwh,
            small2WallKwh,
            small2Window,
            small2DeadlineSec,
            splitSavings,
        };
        if (d2SmallIndex !== null && !avoidedMidWeekCandidate) {
            avoidedMidWeekCandidate = candidate;
        }
        const marginalBigRate = deltaWallKwh > 1e-6 ? marginalBigCost / deltaWallKwh : 0;
        const bigFitsInCheapestPreD1Rate = hasCheaperPreD1Window && marginalBigRate <= minPreD1BuyRate + 0.005;
        if (!bigFitsInCheapestPreD1Rate && (!bestSplit || candidate.splitSavings > bestSplit.splitSavings + 0.005)) {
            bestSplit = candidate;
        }
    }

    if (bestSplit && bestSplit.splitSavings >= MIN_SPLIT_SAVINGS) {
        const batteryAtSmall1Start = batteryAtTime(events, currentBatteryKwh, bestSplit.small1Window.best.startSec);
        const fromSoc1Small = Math.max(0, (batteryAtSmall1Start / settings.capacityKwh) * 100);
        const toSoc1Small = Math.min(100, fromSoc1Small + (bestSplit.small1BatteryKwh / settings.capacityKwh) * 100);
        const batteryAtSmall2Start = batteryAtTime(
            events,
            currentBatteryKwh + bestSplit.small1BatteryKwh,
            bestSplit.small2Window.best.startSec,
        );
        const fromSoc2 = Math.max(0, (batteryAtSmall2Start / settings.capacityKwh) * 100);
        const toSoc2 = Math.min(100, fromSoc2 + (bestSplit.small2BatteryKwh / settings.capacityKwh) * 100);
        const charge1CoveredThrough = coveredThrough(bestSplit.small1BatteryKwh);
        const charge2CoveredThrough = coveredThrough(bestSplit.small1BatteryKwh + bestSplit.small2BatteryKwh);
        return rollForward([
            buildChargeSessionDTO({
                result: bestSplit.small1Window,
                deadlineSec: d1DeadlineSec,
                wallKwh: bestSplit.small1WallKwh,
                fromSocPct: fromSoc1Small,
                toSocPct: toSoc1Small,
                coveredThroughDate: charge1CoveredThrough,
            }),
            buildChargeSessionDTO({
                result: bestSplit.small2Window,
                deadlineSec: bestSplit.small2DeadlineSec,
                wallKwh: bestSplit.small2WallKwh,
                fromSocPct: fromSoc2,
                toSocPct: toSoc2,
                coveredThroughDate: charge2CoveredThrough,
            }),
        ], bestSplit.small1BatteryKwh + bestSplit.small2BatteryKwh,
            bestSplit.small2Window.best.remainingBanks, bestSplit.small2Window.best.endSec);
    }

    const d2BigIndex = findFirstDeadline(demands, 0, currentBatteryKwh + bigAddBatteryKwh, floorKwh);
    if (d2BigIndex !== null && d2BigIndex > d1Index) {
        return rollForward([buildChargeSessionDTO({
            result: bigWindow, deadlineSec: d1DeadlineSec, wallKwh: bigWallKwh,
            fromSocPct: bigFromSocPct, toSocPct: bigToSocPct, coveredThroughDate: coveredThrough(bigAddBatteryKwh),
        })], bigAddBatteryKwh, bigWindow.best.remainingBanks, bigWindow.best.endSec);
    }

    // 4. One charge to target covers all 10 days cleanly (and beat any 2-charge split).
    const coveredDate = coveredThrough(bigAddBatteryKwh);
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
        avoidedNote = `Charging to ${Math.round(bigToSocPct)}% ${startDay} covers through ${coveredDay}, avoiding a mid-week charge at ${formatClock(avoidedMidWeekCandidate.small2Window.best.startSec, params.timeZone)}.`;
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
        charge1: buildChargeSessionDTO({
            result: bigWindow,
            deadlineSec: d1DeadlineSec,
            wallKwh: bigWallKwh,
            fromSocPct: bigFromSocPct,
            toSocPct: bigToSocPct,
            coveredThroughDate: coveredDate,
        }),
        charge2: null,
    };
}
