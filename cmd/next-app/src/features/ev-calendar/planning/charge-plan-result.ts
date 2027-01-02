import { Temporal } from '@js-temporal/polyfill';
import type { PlannedChargeSessionDTO, VehicleChargePlanDTO } from '../contracts/forecast';

type Summary = Omit<VehicleChargePlanDTO, 'status' | 'mode' | 'avoidedChargeNote' | 'charge1' | 'charge2'
    | 'additionalCharges' | 'needsChargingStop' | 'stopCharge'>;

export function unplanned(
    summary: Summary, status: Exclude<VehicleChargePlanDTO['status'], 'planned'>,
): VehicleChargePlanDTO {
    return { ...summary, status, mode: null, avoidedChargeNote: null, charge1: null, charge2: null };
}

export function planned(
    summary: Summary,
    sessions: readonly PlannedChargeSessionDTO[],
    options: { replay?: boolean; needsChargingStop?: boolean; avoidedChargeNote?: string | null },
): VehicleChargePlanDTO {
    // Edited scenarios can deliberately remove every session. Preserve their explicit empty fields.
    const { replay, needsChargingStop, avoidedChargeNote = null } = options;
    return {
        ...summary,
        status: sessions.length || replay ? 'planned' : 'exceeds_capacity',
        mode: sessions.length > 1 ? 'two_charges' : sessions.length ? 'single_big_charge' : null,
        avoidedChargeNote,
        charge1: sessions[0] ?? null,
        charge2: sessions[1] ?? null,
        ...(replay || sessions.length > 2 ? { additionalCharges: sessions.slice(2) } : {}),
        ...(replay || needsChargingStop ? { needsChargingStop: Boolean(needsChargingStop) } : {}),
    };
}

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

export function avoidedChargeNote(
    toSocPct: number, startSec: number, coveredDate: string, avoidedStartSec: number, timeZone: string,
): string {
    const startDay = formatShortDay(
        Temporal.Instant.fromEpochMilliseconds(startSec * 1000)
            .toZonedDateTimeISO(timeZone)
            .toPlainDate()
            .toString(),
        timeZone,
    );
    const coveredDay = formatShortDay(coveredDate, timeZone);
    return `Charging to ${toSocPct}% ${startDay} covers through ${coveredDay}, avoiding a mid-week charge at ${formatClock(avoidedStartSec, timeZone)}.`;
}
