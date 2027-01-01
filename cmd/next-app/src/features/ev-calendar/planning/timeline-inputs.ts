import { createHash } from 'node:crypto';
import { readCurrentBilling } from '@/features/billing/server/current-billing-service';
import { loadHouseholdPatternForSite, toPlanningContextDTO } from '@/lib/household-pattern-service';
import { SiteRepo } from '@/lib/site-repo';
import { SmartShiftJobsRepo } from '@/features/load-planning/server/jobs-repo';
import type { SmartShiftLoadTimingDTO } from '@/features/load-planning/contracts';
import { getSolarForecastForSite, MAXIMUM_USABLE_AGE_MS } from '@/features/solar/server/solar-forecast-service';
import { planVehicleCharges } from './charge-planner';
import { drivingAdjustments } from './driving-temperature';
import { EvCalendarRepo } from '../server/ev-calendar-repo';
import type { TripForecast } from '../contracts/calendar';
import { resolveVehicleCurrentSoc } from '../domain/vehicle-soc';
import { VehicleSocRepo } from '../server/vehicle-soc-repo';

export type VehicleInputs = Omit<Parameters<typeof planVehicleCharges>[0], 'sharedBanksRef'>;

// A pass consumes one bank in display order. Never reuse a prior pass's remaining credits.
export function planHousehold(cars: readonly VehicleInputs[]) {
    const sharedBanksRef = { current: null };
    return cars.map(inputs => planVehicleCharges({ ...inputs, sharedBanksRef }));
}

/** Later cars cannot affect an earlier recommendation. Freeze the balance
 * after the preceding cars, then isolate each alternative's writes. */
export function prepareVehicle(cars: readonly VehicleInputs[], index: number) {
    const sharedBanksRef: { current: Map<string, number> | null } = { current: null };
    for (const input of cars.slice(0, index)) planVehicleCharges({ ...input, sharedBanksRef });
    const balance = sharedBanksRef.current;
    return (overrides: Pick<VehicleInputs, 'trace' | 'scenario'>) => planVehicleCharges({
        ...cars[index], ...overrides, sharedBanksRef: { current: balance },
    });
}

export function planningRates(
    trips: readonly TripForecast[],
    timeZone: string,
    now: Date,
    billingResult: Awaited<ReturnType<typeof readCurrentBilling>>,
    patternEntry: Awaited<ReturnType<typeof loadHouseholdPatternForSite>>,
    forecastResult: Awaited<ReturnType<typeof getSolarForecastForSite>>,
) {
    const summary = billingResult.status === 'current' ? billingResult.summary : null;
    const currencyCode = summary?.currentBill.currency || 'USD';
    const billingCycleEndSec = summary
        ? Math.floor(Date.parse(summary.currentBill.cycleEnd) / 1000)
        : Math.floor(now.getTime() / 1000) + 14 * 86_400;

    let timing: SmartShiftLoadTimingDTO | null = null;
    if (summary?.loadTiming) {
        timing = {
            hasTariff: summary.loadTiming.hasTariff,
            hasCycleData: summary.loadTiming.hasCycleData,
            activeIsCheapest: summary.loadTiming.activeIsCheapest,
            periods: summary.loadTiming.periods,
            pricingPeriods: summary.loadTiming.pricingPeriods,
            tariffTimeline: (summary.loadTiming.tariffTimeline ?? []).map(segment => ({
                start: Math.floor(Date.parse(segment.start) / 1000),
                end: Math.floor(Date.parse(segment.end) / 1000),
                periodKey: segment.periodKey,
                tariffName: segment.tariffName,
                name: segment.name,
                buyRate: segment.buyRate,
                sellRate: segment.sellRate,
            })),
            nextCheaper: summary.loadTiming.nextCheaper ?? null,
            nextCheaperPhrase: summary.loadTiming.nextCheaperPhrase ?? null,
            nextStartPhraseByKey: summary.loadTiming.nextStartPhraseByKey ?? {},
        };
    }

    const computedAtSec = Math.floor(Date.parse(patternEntry.computedAt) / 1000);
    const planningContext = toPlanningContextDTO(patternEntry.pattern, timeZone, computedAtSec);
    const forecastAgeMs = forecastResult.status === 'ready' ? now.getTime() - forecastResult.fetchedAtSec * 1000 : Infinity;
    const intervals = forecastResult.status === 'ready' && forecastAgeMs >= 0 && forecastAgeMs <= MAXIMUM_USABLE_AGE_MS
        ? forecastResult.intervals
        : null;

    const temperatureC = intervals && forecastResult.status === 'ready' ? forecastResult.temperatureC : undefined;
    const tariffVersions = billingResult.status === 'current' ? billingResult.tariffVersions : undefined;
    const adjustments = drivingAdjustments(trips, temperatureC);
    return { currencyCode, timing, context: planningContext, intervals, adjustments, billingCycleEndSec, tariffVersions };
}

/**
 * The bill read the forecast needs. Its load-timing timeline runs 11 days ahead so charges can be
 * planned past the 7-day default. A caller that also renders Smart Shift can start this read once
 * and pass it to both (`billing` here and in `evaluateSmartShiftForSite`).
 */
export const EV_FORECAST_BILLING_OPTIONS = {
    includeOutlook: false,
    includeLoadTimingTimeline: true,
    loadTimingHorizonDays: 11,
    refreshStale: false,
} as const;

// Deliberately expose only read methods. The regular forecast can seed jobs,
// prune trips, register solar demand and sync calendars even on a cache hit.
export async function loadTimelineInputs(siteId: string, memberId: string, vehicleJobId: string, now: Date) {
    const calendar = new EvCalendarRepo();
    const viewer = new EvCalendarRepo(undefined, undefined, memberId);
    const soc = new VehicleSocRepo();
    const [site, jobs, feeds, pending, location] = await Promise.all([
        new SiteRepo().getSite(siteId), new SmartShiftJobsRepo().list(siteId), calendar.listSubscriptions(siteId),
        calendar.hasPendingDriving(siteId, now), calendar.getSiteContext(siteId, { includeMemberEmails: false }),
    ]);
    const cars = jobs.filter(job => job.kind === 'car' && job.carSettings);
    if (!site || !cars.some(car => car.id === vehicleJobId)) return 'missing';
    if (pending || !feeds.length) return 'unavailable';
    const [visible, trips, unavailable, snapshots, anchors, bill, pattern, solar] = await Promise.all([
        viewer.listSubscriptions(siteId),
        calendar.listTripForecasts(siteId, undefined, now),
        calendar.vehicleUnavailability(siteId, now),
        soc.latestBySite(siteId),
        soc.latestConfirmedAnchorsBySite(siteId),
        readCurrentBilling(siteId, EV_FORECAST_BILLING_OPTIONS),
        loadHouseholdPatternForSite(site, now),
        getSolarForecastForSite(site, { now, readOnly: true }).catch(() => ({ status: 'none' as const })),
    ]);
    if (bill.status !== 'current' || trips.some(t => !t.excluded && t.homeChanged)) return 'unavailable';
    const { currencyCode, ...pricing } = planningRates(trips, site.timezone, now, bill, pattern, solar);
    const visibleSubscriptionIds = new Set(visible.map(sub => sub.id));
    const inputs: VehicleInputs[] = cars.map(car => ({
        car, now, trips, visibleSubscriptionIds, timeZone: site.timezone, ...pricing,
        estimatedSoc: resolveVehicleCurrentSoc(car, snapshots.get(car.id) ?? null, now),
        confirmedAnchor: anchors.get(car.id) ?? null,
        unavailableUntil: unavailable.get(car.id),
    }));
    const basis = createHash('sha256').update(JSON.stringify({
        home: location?.home,
        feeds: feeds.map(f => [f.id, f.updatedAt]),
        snapshots: [...snapshots].sort(([a], [b]) => a.localeCompare(b)),
        observed: bill.energyDataThrough,
    })).digest('hex');
    return { inputs, currencyCode, basis };
}
