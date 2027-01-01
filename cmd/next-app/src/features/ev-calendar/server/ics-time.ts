import { Temporal } from '@js-temporal/polyfill';

export type IcsDateValue =
    | { kind: 'date'; date: Temporal.PlainDate }
    /** `utc` values carry a Z; otherwise `tzid` names the zone, or neither means floating time. */
    | { kind: 'datetime'; local: Temporal.PlainDateTime; utc: boolean; tzid: string | null };

const DATE = /^(\d{4})(\d{2})(\d{2})$/;
const DATE_TIME = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/;

/** Parses one DATE or DATE-TIME value; `tzid` comes from the property's TZID parameter. */
export function parseDateValue(raw: string, params: Record<string, string>): IcsDateValue | null {
    const value = raw.trim();
    try {
        const dateMatch = DATE.exec(value);
        if (dateMatch && (params.VALUE === undefined || params.VALUE.toUpperCase() === 'DATE')) {
            return {
                kind: 'date',
                date: Temporal.PlainDate.from(
                    { year: Number(dateMatch[1]), month: Number(dateMatch[2]), day: Number(dateMatch[3]) },
                    { overflow: 'reject' },
                ),
            };
        }
        const match = DATE_TIME.exec(value);
        if (!match) return null;
        const local = Temporal.PlainDateTime.from({
            year: Number(match[1]), month: Number(match[2]), day: Number(match[3]),
            // A leap second (60) clamps rather than failing the event.
            hour: Number(match[4]), minute: Number(match[5]), second: Math.min(59, Number(match[6])),
        }, { overflow: 'reject' });
        const utc = match[7] === 'Z';
        return { kind: 'datetime', local, utc, tzid: utc ? null : params.TZID ?? null };
    } catch {
        return null;
    }
}

// Outlook publishes Windows zone names; map the common ones. Anything else falls back to the site zone.
const WINDOWS_ZONES: Readonly<Record<string, string>> = {
    'pacific standard time': 'America/Los_Angeles',
    'mountain standard time': 'America/Denver',
    'us mountain standard time': 'America/Phoenix',
    'central standard time': 'America/Chicago',
    'eastern standard time': 'America/New_York',
    'us eastern standard time': 'America/Indiana/Indianapolis',
    'alaskan standard time': 'America/Anchorage',
    'hawaiian standard time': 'Pacific/Honolulu',
    'atlantic standard time': 'America/Halifax',
    'newfoundland standard time': 'America/St_Johns',
    'gmt standard time': 'Europe/London',
    'w. europe standard time': 'Europe/Berlin',
    'romance standard time': 'Europe/Paris',
    'central europe standard time': 'Europe/Budapest',
    'aus eastern standard time': 'Australia/Sydney',
    'e. australia standard time': 'Australia/Brisbane',
    'aus central standard time': 'Australia/Darwin',
    'cen. australia standard time': 'Australia/Adelaide',
    'w. australia standard time': 'Australia/Perth',
    'new zealand standard time': 'Pacific/Auckland',
    'fle standard time': 'Europe/Helsinki',
    'gtb standard time': 'Europe/Athens',
    'india standard time': 'Asia/Kolkata',
    'tokyo standard time': 'Asia/Tokyo',
    'china standard time': 'Asia/Shanghai',
    'singapore standard time': 'Asia/Singapore',
    'korea standard time': 'Asia/Seoul',
    'taipei standard time': 'Asia/Taipei',
    'e. south america standard time': 'America/Sao_Paulo',
    'sa pacific standard time': 'America/Bogota',
    'central standard time (mexico)': 'America/Mexico_City',
    'utc': 'UTC',
};

function isValidZone(zone: string): boolean {
    try {
        Temporal.Now.instant().toZonedDateTimeISO(zone);
        return true;
    } catch {
        return false;
    }
}

/** Resolves a TZID (IANA, `/vendor/.../Area/City`, or a Windows name) to an IANA zone, or the fallback. */
export function resolveTimeZone(tzid: string | null, fallback: string): string {
    if (!tzid) return fallback;
    const trimmed = tzid.trim();
    if (isValidZone(trimmed)) return trimmed;
    const areaCity = /([A-Za-z_]+\/[A-Za-z_+-]+(?:\/[A-Za-z_+-]+)?)$/.exec(trimmed)?.[1];
    if (areaCity && isValidZone(areaCity)) return areaCity;
    const windows = WINDOWS_ZONES[trimmed.toLowerCase()];
    return windows ?? fallback;
}

/** A DATE-TIME value as a zoned time; floating values use `zone`. */
export function zonedFrom(value: Extract<IcsDateValue, { kind: 'datetime' }>, zone: string): Temporal.ZonedDateTime {
    if (value.utc) return value.local.toZonedDateTime('UTC').withTimeZone(zone);
    return value.local.toZonedDateTime(zone, { disambiguation: 'compatible' });
}
