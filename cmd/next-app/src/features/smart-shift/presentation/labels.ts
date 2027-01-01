import { formatTouName } from '@/lib/format-utils';
import type { SiteLoadProfile } from '@/features/load-planning/domain/jobs';
import type { SmartShiftLoadTimingDTO, SmartShiftUnavailableReason } from '@/features/load-planning/contracts';
import { SMART_SHIFT_COPY } from './presentation-model';

export function formatSmartShiftRate(rate: number, currencyCode: string, locale = 'en-US'): string {
    const formatted = new Intl.NumberFormat(locale, {
        style: 'currency',
        currency: currencyCode,
        minimumFractionDigits: 2,
        maximumFractionDigits: 4,
    }).format(rate);
    return `${formatted}/kWh`;
}

export function formatShortDate(epochSec: number, timeZone: string, locale = 'en-US'): string {
    return new Intl.DateTimeFormat(locale, {
        timeZone,
        month: 'short',
        day: 'numeric',
    }).format(new Date(epochSec * 1000));
}

function formatClockTime(epochSec: number, timeZone: string, locale = 'en-US'): string {
    return new Intl.DateTimeFormat(locale, {
        timeZone,
        hour: 'numeric',
        minute: '2-digit',
    }).format(new Date(epochSec * 1000));
}

function localDayKey(epochSec: number, timeZone: string): string {
    return new Intl.DateTimeFormat('en-CA', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
    }).format(new Date(epochSec * 1000));
}

export function formatWhen(targetSec: number, nowSec: number, timeZone: string): string {
    const clock = formatClockTime(targetSec, timeZone);
    return localDayKey(targetSec, timeZone) === localDayKey(nowSec, timeZone)
        ? `at ${clock}`
        : `tomorrow at ${clock}`;
}

export function capitalized(phrase: string): string {
    if (!phrase) return phrase;
    return phrase.charAt(0).toUpperCase() + phrase.slice(1);
}

export function roundedKwh(kwh: number): number {
    if (!Number.isFinite(kwh)) return 0;
    return Math.round(kwh);
}

export function signedKwh(kwh: number): string {
    const value = roundedKwh(kwh);
    if (value > 0) return `+${value}`;
    if (value < 0) return `\u2212${-value}`;
    return '0';
}

export function balanceLabel(kwh: number): string {
    const value = roundedKwh(kwh);
    if (value > 0) return `${value} kWh banked`;
    if (value < 0) return `${-value} kWh owed`;
    return '0 kWh';
}

export function endLabel(kwh: number): string {
    return balanceLabel(kwh);
}

export function periodTitle(key: string, timing: SmartShiftLoadTimingDTO): string {
    const raw = timing.tariffTimeline.find(segment => segment.periodKey === key)?.name ?? key;
    return formatTouName(raw);
}

export function gerund(verb: string): string {
    const lower = verb.toLowerCase();
    const addingIng = (stem: string): string => {
        const last = stem.charAt(stem.length - 1);
        const isUpper = last !== '' && last === last.toUpperCase() && last !== last.toLowerCase();
        return `${stem}${isUpper ? 'ING' : 'ing'}`;
    };
    if (
        lower.endsWith('e') &&
        !lower.endsWith('ee') &&
        !lower.endsWith('ye') &&
        !lower.endsWith('oe') &&
        lower.length > 2
    ) {
        return addingIng(verb.slice(0, -1));
    }
    const vowels = new Set(['a', 'e', 'i', 'o', 'u']);
    if (
        lower.length === 3 &&
        !vowels.has(lower[0]) &&
        vowels.has(lower[1]) &&
        !vowels.has(lower[2]) &&
        !'wxy'.includes(lower[2])
    ) {
        return addingIng(verb + verb.slice(-1));
    }
    return addingIng(verb);
}

export function resolveActionVerb(job: SiteLoadProfile): string {
    const explicit = job.actionVerb?.trim();
    if (explicit) return explicit;
    if (job.kind === 'car') return 'Charge';
    if (job.kind === 'appliance') {
        const first = job.name.trim().split(/\s+/)[0] ?? '';
        if (first.toLowerCase() === 'wash' || first.toLowerCase() === 'dry') {
            return first;
        }
    }
    return 'Start';
}

export function getBlockedMessage(
    reason: SmartShiftUnavailableReason | null | undefined,
    job: SiteLoadProfile | null,
    nowSec: number,
    billingCycleEndSec: number,
): string | null {
    if (!reason) return null;
    switch (reason) {
        case 'missingTariff':
            return SMART_SHIFT_COPY.missingRatePlanMessage;
        case 'incompleteBalance':
            return SMART_SHIFT_COPY.incompleteBalanceMessage;
        case 'staleBalance':
            return SMART_SHIFT_COPY.staleMessage;
        case 'noEnergyNeeded':
            return SMART_SHIFT_COPY.noEnergyMessage;
        case 'noFittingRun':
            if (job && nowSec + job.durationHours * 3600 > billingCycleEndSec) {
                return SMART_SHIFT_COPY.billingCycleMessage;
            }
            return SMART_SHIFT_COPY.tooLongMessage;
        case 'invalidInput':
        case 'incompleteCoverage':
        case 'incompleteContext':
            return SMART_SHIFT_COPY.cannotCompareMessage;
    }
}
