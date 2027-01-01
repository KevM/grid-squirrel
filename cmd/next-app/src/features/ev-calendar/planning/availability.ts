import { createHash } from 'node:crypto';
import type { Temporal } from '@js-temporal/polyfill';
import type { SmartShiftCarSettingsDTO, SmartShiftTariffSegmentDTO } from '@/features/load-planning/contracts';
import type { ResolvedCarDrivingSettings } from '@/features/load-planning/domain/driving-settings';
import type { TripForecast } from '../contracts/calendar';
import { orderAbsences, type AwayInterval } from './home-windows';
import { tripAwayEndSec, tripAwayStartSec } from './driving-demand';
import { FORECAST_HORIZON_DAYS } from './planning-units';
import type { TimelineTrace } from './timeline-projection';

export function buildAvailability(params: {
    vehicleJobId: string;
    trips: readonly TripForecast[];
    now: Date;
    today: Temporal.PlainDate;
    unavailableUntil?: Date;
    chargingLevel: SmartShiftCarSettingsDTO['chargingLevel'];
    driving: ResolvedCarDrivingSettings;
    tariffVersions?: ReadonlyMap<string, number | undefined>;
    temperatureExtras: readonly [number, number][];
    timeline: readonly SmartShiftTariffSegmentDTO[];
    horizonEndSec: number;
    trace?: TimelineTrace;
}) {
    const { driving, timeline, horizonEndSec, temperatureExtras, today } = params;
    const nowSec = Math.floor(params.now.getTime() / 1000);
    const rawAway = params.trips
        .filter(t => t.vehicleJobId === params.vehicleJobId && !t.excluded && t.skipReason === null)
        .map(t => ({
            startSec: tripAwayStartSec(t),
            endSec: tripAwayEndSec(t),
            knownReturn: Boolean(t.returnAt),
            chainedFromPrevious: t.chainedFromPrevious,
        }))
        .filter(interval => Number.isFinite(interval.startSec) && Number.isFinite(interval.endSec) && interval.endSec > interval.startSec)
        .sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);
    // Tariff versions are immutable. Record the active version and actual switches,
    // omitting rolling query edges, live export balances and relative time labels.
    const lastDay = today.add({ days: FORECAST_HORIZON_DAYS - 1 }).toString();
    const versions = [...params.tariffVersions ?? []]
        .filter(([date]) => date >= today.toString() && date <= lastDay)
        .sort(([a], [b]) => a.localeCompare(b));
    const switches = versions.filter(([, id], i) => i > 0 && id !== versions[i - 1][1]);
    // Bind local reminders to availability without sending other members' appointments.
    // Use schedule inputs, never the moving "now" boundary of an active absence.
    const revision = createHash('sha256').update(JSON.stringify([
        rawAway, params.unavailableUntil ?? null, params.chargingLevel, driving.chargingEfficiency,
        driving.efficiencyMiPerKwh, driving.dailyBaselineMiles, versions[0]?.[1], switches,
        process.env.EV_TIMELINE_ENABLED === '1',
        ...temperatureExtras,
    ])).digest('hex');
    const awayIntervals: AwayInterval[] = [];
    if (params.unavailableUntil && params.unavailableUntil > params.now) {
        awayIntervals.push({ startSec: nowSec, endSec: Math.ceil(params.unavailableUntil.getTime() / 1000) });
    }
    for (const interval of rawAway) {
        const prev = awayIntervals[awayIntervals.length - 1];
        if (prev && (interval.chainedFromPrevious || interval.startSec <= prev.endSec)) {
            prev.endSec = Math.max(prev.endSec, interval.endSec);
        } else if (!prev && interval.chainedFromPrevious && interval.startSec > nowSec) {
            awayIntervals.push({ startSec: nowSec, endSec: interval.endSec });
        } else {
            awayIntervals.push({ startSec: interval.startSec, endSec: interval.endSec });
        }
    }

    // Use the same priced home intervals for recovery, split sessions and later
    // top-ups. A change of rate alone does not interrupt a charging window.
    const unavailable = [...awayIntervals];
    let cursor = nowSec;
    for (const segment of timeline) {
        if (segment.start > cursor) unavailable.push({ startSec: cursor, endSec: segment.start });
        cursor = Math.max(cursor, segment.end);
    }
    if (cursor < horizonEndSec) unavailable.push({ startSec: cursor, endSec: horizonEndSec });
    const ordered = orderAbsences(unavailable);
    if (params.trace) {
        // An appointment end alone does not establish a safe return time.
        const uncertain = params.trips.filter(t => t.vehicleJobId === params.vehicleJobId && !t.excluded
            && t.skipReason === null && !t.returnAt);
        params.trace.rateChanges = timeline.map(segment => segment.start);
        params.trace.blocked = uncertain.length === 0 ? ordered : orderAbsences([...unavailable, ...uncertain.map(t => ({
            startSec: tripAwayStartSec(t), endSec: horizonEndSec,
        }))]);
    }
    return { unavailable: ordered, revision };
}
