import { formatSmartShiftCurrency } from '@/features/load-planning/presentation/currency';
import type { EvCalendarForecastDTO, PlannedChargeSessionDTO, VehicleChargePlanDTO, EvCalendarBillSummaryDTO, DetectedEvChargePrompt } from '../contracts/forecast';

// Calm, benefit-first user-facing strings for the calendar EV charging forecast,
// following docs/voice-and-terms.md (per-charge and per-day totals only).

type Sessions = Pick<VehicleChargePlanDTO, 'charge1' | 'charge2' | 'stopCharge' | 'additionalCharges' | 'needsChargingStop'>;
type ForecastContext = Pick<EvCalendarForecastDTO, 'generatedAt' | 'timeZone' | 'currencyCode'>;

export function needsSeparateStopWarning(plan: Sessions): boolean {
    return plan.needsChargingStop === true
        && ![plan.charge1, plan.stopCharge, plan.charge2, ...plan.additionalCharges ?? []]
            .some(charge => charge?.needsChargingStop);
}

function chargeClock({ generatedAt, timeZone }: ForecastContext) {
    const day = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
    const time = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit' });
    const hour = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', hourCycle: 'h23' });
    const weekday = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' });
    const calendarDay = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short' });
    const nowMs = Date.parse(generatedAt);
    const today = Number.isFinite(nowMs) ? day.format(nowMs) : '';

    function when(iso: string) {
        const ms = Date.parse(iso);
        if (!Number.isFinite(ms)) return '';
        const label = day.format(ms) === today
            ? (Number(hour.format(ms)) >= 18 ? 'tonight' : 'today')
            : weekday.format(ms);
        return `${label} at ${time.format(ms)}`;
    }

    function through(ymd: string) {
        // This is already a site-local date. Do not shift it through the site zone a second time.
        const [year, month, date] = ymd.split('-').map(Number);
        if (!year || !month || !date) return ymd;
        return calendarDay.format(Date.UTC(year, month - 1, date, 12));
    }
    return { when, through };
}

/** Share one set of formatters across the forecast, including all vehicles on Estimated Bill. */
export function chargeSummaries(context: ForecastContext) {
    let clock: ReturnType<typeof chargeClock> | undefined;
    function describe(charge: PlannedChargeSessionDTO, first: boolean) {
        clock ??= chargeClock(context);
        const when = clock.when(charge.startAt);
        if (charge.needsChargingStop) {
            return `Plug in ${when} to charge to ${charge.toSocPct}%. Plan a charging stop along the way.`;
        }
        const kwh = Math.round(charge.wallKwh);
        const through = clock.through(charge.coveredThroughDate);
        if (!first) return `Next charge planned ${when} (about ${kwh} kWh, ${charge.periodName}) to cover through ${through}`;
        const base = `Charge about ${kwh} kWh ${when} (${charge.periodName}) to cover through ${through}`;
        return charge.estimatedSavings >= 0.25
            ? `${base} · Save about ${formatSmartShiftCurrency(charge.estimatedSavings, context.currencyCode)}`
            : base;
    }

    return (plan: Sessions) => {
        const first = plan.charge1 ?? plan.stopCharge;
        const later = [plan.charge2, ...plan.additionalCharges ?? []];
        return {
            first: first ? describe(first, true) : null,
            later: later.flatMap(charge => charge ? [{ startAt: charge.startAt, text: describe(charge, false) }] : []),
            warning: needsSeparateStopWarning(plan) ? 'Plan a charging stop along the way.' : null,
        };
    };
}

export function formatEstimatedBatterySummary(
    vehicleName: string,
    plan: Pick<VehicleChargePlanDTO, 'estimatedSoc' | 'targetStateOfCharge'>,
): string {
    const prefix = plan.estimatedSoc.confidence === 'estimated' ? 'est. ' : '';
    return `${vehicleName} · ${prefix}${Math.round(plan.estimatedSoc.socPct)}% → ${Math.round(plan.targetStateOfCharge)}%`;
}

export function formatDetectedChargeBanner(prompt: DetectedEvChargePrompt): string {
    return `Detected an estimated ${Math.round(prompt.addedWallKwh)} kWh charge — update ${prompt.vehicleName} to ${Math.round(prompt.estimatedSocPct)}%?`;
}

export function formatBillPlannedEvHeadline(summary: EvCalendarBillSummaryDTO): string {
    const kwh = Math.round(summary.totalPlannedWallKwh);
    const cost = formatSmartShiftCurrency(summary.totalEstimatedCost, summary.currencyCode);
    return `Next planned charges: about ${kwh} kWh · est. ${cost}`;
}

export function formatBillPlannedEvFunding(summary: EvCalendarBillSummaryDTO): string {
    const cushion = Math.round(summary.totalExportCushionKwh);
    const grid = Math.round(summary.totalGridKwh);
    if (cushion > 0 && grid > 0) {
        return `About ${cushion} kWh from your export cushion · about ${grid} kWh at the grid rate.`;
    }
    if (cushion > 0) {
        return 'Your export cushion covers these planned charges.';
    }
    return 'No export cushion here yet · priced at the grid rate.';
}
