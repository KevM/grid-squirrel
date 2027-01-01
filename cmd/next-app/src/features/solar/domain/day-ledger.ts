import type { DayLedgerEncoded, SolarDayType } from '../contracts/layout';

function parseUtcDayNumber(day: string): number {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
    if (!match) {
        throw new Error(`Invalid site-local day key: ${day}`);
    }
    const year = Number(match[1]);
    const month = Number(match[2]);
    const date = Number(match[3]);
    return Math.floor(Date.UTC(year, month - 1, date) / 86_400_000);
}

function formatUtcDayNumber(dayNumber: number): string {
    return new Date(dayNumber * 86_400_000).toISOString().slice(0, 10);
}

function dayTypeToChar(type: SolarDayType): string {
    switch (type) {
        case 'clear':
            return 'c';
        case 'cloudy':
            return 'o';
        case 'none':
            return 'n';
    }
}

function charToDayType(char: string): SolarDayType | null {
    switch (char) {
        case 'c':
            return 'clear';
        case 'o':
            return 'cloudy';
        case 'n':
            return 'none';
        default:
            return null;
    }
}

export function encodeDayLedger(days: Record<string, SolarDayType>): DayLedgerEncoded {
    const sorted = Object.keys(days).sort();
    if (sorted.length === 0) {
        return { firstDay: null, types: '' };
    }
    const firstDay = sorted[0];
    const lastDay = sorted[sorted.length - 1];
    const firstNum = parseUtcDayNumber(firstDay);
    const span = parseUtcDayNumber(lastDay) - firstNum;
    const chars = new Array<string>(span + 1).fill('-');
    for (const day of sorted) {
        const offset = parseUtcDayNumber(day) - firstNum;
        if (offset >= 0 && offset < chars.length) {
            chars[offset] = dayTypeToChar(days[day]);
        }
    }
    return { firstDay, types: chars.join('') };
}

export function decodeDayLedger(firstDay: string | null, types: string): Record<string, SolarDayType> {
    if (!firstDay || types.length === 0) {
        return {};
    }
    const firstNum = parseUtcDayNumber(firstDay);
    const result: Record<string, SolarDayType> = {};
    for (let index = 0; index < types.length; index += 1) {
        const type = charToDayType(types[index]);
        if (type !== null) {
            result[formatUtcDayNumber(firstNum + index)] = type;
        }
    }
    return result;
}

/** A malformed stored date must not prevent the site from rendering. */
export function readStoredDayLedger(firstDay: string | null, types: string): Record<string, SolarDayType> {
    return firstDay && /^\d{4}-\d{2}-\d{2}$/.test(firstDay) ? decodeDayLedger(firstDay, types) : {};
}
