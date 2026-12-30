import { Temporal } from '@js-temporal/polyfill';
import { readCurrentBilling } from '../current-billing-service';
import type { SiteWithTariffs } from '../db-types';
import { createEnergyRepo } from '../energy-repo-factory';
import type { CachedHouseholdPattern } from '../household-pattern-cache';
import { loadHouseholdPatternForSite, toPlanningContextDTO } from '../household-pattern-service';
import { SiteRepo } from '../site-repo';
import { resolveCarDrivingSettings, type SiteLoadProfile } from '../smart-shift-jobs';
import { SmartShiftJobsRepo } from '../smart-shift-jobs-repo';
import type { SmartShiftLoadTimingDTO } from '../smart-shift-wasm';
import {
    getSolarForecastForSite,
    MAXIMUM_USABLE_AGE_MS,
    type SolarForecastResult,
} from '../solar-forecast-service';
import { planVehicleCharges, type VehicleChargePlanDTO } from './charge-planner';
import { defaultCalendarSyncDeps, syncSiteCalendars, type CalendarSyncDeps, type SiteCalendarSyncResult } from './calendar-sync-service';
import { EvCalendarRepo, type CalendarSubscription, type TripForecast } from './ev-calendar-repo';
import { detectCompletedEvCharge, type DetectedEvChargePrompt } from './ev-charge-detection';
import { resolveVehicleCurrentSoc, VehicleSocRepo, type VehicleCurrentSoc } from './vehicle-soc-repo';

const SYNC_COOLDOWN_MS = 5 * 60 * 1000;
const DETECT_LOOKBACK_MS = 48 * 60 * 60 * 1000;

export interface EvCalendarBillSummaryDTO {
    hasPlannedCharges: boolean;
    totalPlannedWallKwh: number;
    totalEstimatedCost: number;
    totalExportCushionKwh: number;
    totalGridKwh: number;
    currencyCode: string;
}

export interface EvCalendarForecastDTO {
    siteId: string;
    timeZone: string;
    currencyCode: string;
    hasCalendars: boolean;
    subscriptions: CalendarSubscription[];
    lastSyncedAt: string | null;
    syncStatus: string | null;
    /** Household estimate validity, independent of the viewer's feed diagnostics. */
    hasStaleTripEstimates?: boolean;
    calendarSummary?: string;
    /** Only what the owner can do about their trips, for a page that shows the count itself. */
    calendarAdvice?: string;
    detectedCharge: DetectedEvChargePrompt | null;
    vehicles: VehicleChargePlanDTO[];
    billSummary: EvCalendarBillSummaryDTO;
    generatedAt: string;
    /** True when stale calendars were served from cache while a non-blocking sync runs. */
    syncPending?: boolean;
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

export interface EvCalendarForecastOptions {
    memberId?: string;
    now?: Date;
    syncIfStale?: boolean;
    /**
     * When `false` and `scheduleBackground` is provided, stale calendar syncs run in the background
     * while returning the latest cached forecast immediately (used on SSR so external ICS / Apple Maps
     * calls never block initial page rendering). Defaults to `true`.
     */
    allowBlockingSync?: boolean;
    forceSync?: boolean;
    /**
     * When `false`, skips reading 48 h of raw energy history and detecting completed EV charges
     * (used on headless surfaces like Bill Outlook that never show the charge-detection prompt).
     * Defaults to `true`.
     */
    includeChargeDetection?: boolean;
    scheduleBackground?: (fn: () => Promise<void>) => void;
    /** Site row the caller already loaded; skips `siteRepo.getSite`. */
    site?: Pick<SiteWithTariffs, 'id' | 'timezone' | 'json'>;
    /** A read the caller already started with `EV_FORECAST_BILLING_OPTIONS`; skips this function's own read. */
    billing?: ReturnType<typeof readCurrentBilling>;
    /** A household-pattern read the caller already started; skips this function's own read. */
    householdPattern?: Promise<CachedHouseholdPattern>;
    /** A solar-forecast read the caller already started; skips this function's own read. */
    solarForecast?: Promise<SolarForecastResult>;
    /** A jobs read the caller already started; skips `jobsRepo.listOrSeed`. */
    jobs?: Promise<SiteLoadProfile[]>;
    deps?: {
        siteRepo?: Pick<SiteRepo, 'getSite'>;
        jobsRepo?: Pick<SmartShiftJobsRepo, 'listOrSeed'>;
        viewerRepo?: Pick<EvCalendarRepo, 'listSubscriptions'>;
        calendarRepo?: Pick<EvCalendarRepo, 'listSubscriptions' | 'listTripForecasts'>
            & Partial<Pick<EvCalendarRepo, 'pruneFinishedTrips' | 'vehicleUnavailability'>>;
        socRepo?: Pick<VehicleSocRepo, 'latestBySite' | 'getDismissedChargeEndedAt'>
            & Partial<Pick<VehicleSocRepo, 'latestConfirmedAnchorsBySite'>>;
        syncCalendars?: (siteId: string, deps?: CalendarSyncDeps, options?: { force?: boolean }) => Promise<SiteCalendarSyncResult>;
        readBilling?: typeof readCurrentBilling;
        loadPattern?: typeof loadHouseholdPatternForSite;
        getForecast?: typeof getSolarForecastForSite;
        readRecentEnergy?: (siteId: string, timeZone: string, from: Date, to: Date) => Promise<Array<{ timestamp: Date | string; load_power: number }>>;
    };
}

const roundOne = (n: number) => Math.round(n * 10) / 10;
const roundTwo = (n: number) => Math.round(n * 100) / 100;

function shouldSyncSubscriptions(subscriptions: readonly CalendarSubscription[], now: Date, timeZone: string): boolean {
    if (subscriptions.length === 0) return false;
    const today = Temporal.Instant.fromEpochMilliseconds(now.getTime()).toZonedDateTimeISO(timeZone).toPlainDate();
    return subscriptions.some(sub => {
        if (!sub.lastParsedAt || !sub.lastFetchedAt) return true;
        const parsedDay = Temporal.Instant.from(sub.lastParsedAt).toZonedDateTimeISO(timeZone).toPlainDate();
        if (!parsedDay.equals(today)) return true;
        const fetchedMs = Date.parse(sub.lastFetchedAt);
        return !Number.isFinite(fetchedMs) || now.getTime() - fetchedMs >= SYNC_COOLDOWN_MS;
    });
}

/** One line about the calendars, and the part of it that asks the owner to do something. */
interface CalendarFeedback {
    summary: string;
    advice?: string;
}

function calendarFeedback({
    status, needsDefault, taggedOnly, multipleCars, upcoming, syncResult,
}: {
    status: string | null;
    needsDefault: boolean;
    taggedOnly: boolean;
    multipleCars: boolean;
    upcoming: TripForecast[];
    syncResult?: SiteCalendarSyncResult;
}): CalendarFeedback {
    if (status === 'paused') return { summary: 'Calendar sync is paused.', advice: 'Calendar sync is paused.' };
    if (status === 'no_cars') return { summary: 'Add a car in Smart Shift to plan trips.' };
    if (status === 'no_home_location') return { summary: 'Add your home address to calculate driving distances.' };
    if (status?.startsWith('maps_')) return { summary: 'Apple Maps could not calculate routes. Try syncing again later.' };
    if (status === 'pending' || !status) return { summary: 'Waiting for calendar sync.' };
    if (status !== 'ok' && status !== 'not_modified') return { summary: 'Could not sync all calendars. Try again later.' };

    const count = upcoming.filter(trip => !trip.excluded && !trip.skipReason).length;
    const scope = multipleCars ? ' across all cars' : '';
    const summary = count
        ? `Calendar synced. ${count} upcoming ${count === 1 ? 'trip' : 'trips'}${scope}.`
        : 'Calendar synced. No upcoming drives in the next 10 days.';
    const withAdvice = (advice: string): CalendarFeedback => ({ summary: `${summary} ${advice}`, advice });
    if (needsDefault) {
        return withAdvice('Choose a default car in Smart Shift → Manage Jobs to include untagged events.');
    }
    if (count) return { summary };
    if (upcoming.length) {
        if (upcoming.every(trip => trip.excluded)) return withAdvice('All trips were excluded.');
        if (upcoming.every(trip => trip.skipReason === 'over_driving_limit')) {
            return withAdvice('All trips exceed the calendar’s driving limit.');
        }
        if (upcoming.every(trip => trip.skipReason === 'location_not_found')) {
            return withAdvice('Apple Maps could not find a route. Check the event addresses.');
        }
        return withAdvice('Check skipped and excluded trips.');
    }
    if (taggedOnly) return withAdvice('Add a matching car tag to events with a driving address.');
    const stats = syncResult?.subscriptions.map(sub => sub.stats);
    if (stats?.length && stats.every(entry => entry?.instances === 0)) {
        return { summary: 'Calendar synced. No events found in the next 10 days.' };
    }
    if (stats?.some(entry => entry?.excluded.no_vehicle)) {
        return withAdvice('Add a matching car tag to events with a driving address.');
    }
    if (stats?.some(entry => entry?.excluded.no_location)) {
        return withAdvice('Add a driving address to events with no location.');
    }
    return withAdvice('Check event locations and ignored places.');
}

// Legacy iOS treats charge1 as sufficient and independently lists charge2 in details.
// Expose only the ordinary prefix there. Stop-dependent windows must stay together
// for modern clients, ordered after any ordinary sessions. Bill the original plan.
function forForecastClients(plan: VehicleChargePlanDTO): VehicleChargePlanDTO {
    const firstStop = plan.charge1?.needsChargingStop ? plan.charge1 : null;
    const secondStop = plan.charge2?.needsChargingStop ? plan.charge2 : null;
    if (!firstStop && !secondStop) return plan;
    return {
        ...plan,
        ...(firstStop ? { status: 'exceeds_capacity' as const, stopCharge: firstStop, charge1: null } : {}),
        mode: firstStop ? null : 'single_big_charge',
        charge2: null,
        additionalCharges: [...(plan.charge2 ? [plan.charge2] : []), ...plan.additionalCharges ?? []],
    };
}

function summarizeBillImpact(vehicles: readonly VehicleChargePlanDTO[], currencyCode: string): EvCalendarBillSummaryDTO {
    let totalPlannedWallKwh = 0;
    let totalEstimatedCost = 0;
    let totalExportCushionKwh = 0;
    let totalGridKwh = 0;
    let hasPlannedCharges = false;

    for (const vehicle of vehicles) {
        for (const charge of [vehicle.charge1, vehicle.charge2, ...vehicle.additionalCharges ?? []]) {
            if (!charge) continue;
            hasPlannedCharges = true;
            totalPlannedWallKwh += charge.wallKwh;
            totalEstimatedCost += charge.estimatedCost;
            totalExportCushionKwh += charge.exportCushionKwh;
            totalGridKwh += charge.gridKwh;
        }
    }

    return {
        hasPlannedCharges,
        totalPlannedWallKwh: roundOne(totalPlannedWallKwh),
        totalEstimatedCost: roundTwo(totalEstimatedCost),
        totalExportCushionKwh: roundOne(totalExportCushionKwh),
        totalGridKwh: roundOne(totalGridKwh),
        currencyCode,
    };
}

/**
 * Builds the headless-safe Next-2-Charges forecast for a site (no per-trip distances,
 * addresses, or coordinates). Optionally syncs stale calendars on demand first.
 */
export async function getEvCalendarForecastForSite(
    siteId: string,
    options: EvCalendarForecastOptions = {},
): Promise<EvCalendarForecastDTO | null> {
    const now = options.now ?? new Date();
    const siteRepo = options.deps?.siteRepo ?? new SiteRepo();
    const jobsRepo = options.deps?.jobsRepo ?? new SmartShiftJobsRepo();
    const calendarRepo = options.deps?.calendarRepo ?? new EvCalendarRepo();
    const socRepo = options.deps?.socRepo ?? new VehicleSocRepo();
    const syncFn = options.deps?.syncCalendars ?? ((id, deps, opts) => syncSiteCalendars(id, deps ?? (options.memberId ? defaultCalendarSyncDeps(options.memberId) : undefined), opts));
    const readBilling = options.deps?.readBilling ?? readCurrentBilling;
    const loadPattern = options.deps?.loadPattern ?? loadHouseholdPatternForSite;
    const getForecast = options.deps?.getForecast ?? getSolarForecastForSite;
    const readRecentEnergy = options.deps?.readRecentEnergy
        ?? ((id, tz, from, to) => createEnergyRepo(tz).getRawEnergyData(id, from, to));

    const includeChargeDetection = options.includeChargeDetection ?? true;
    const [site, initialSubscriptions, initialJobs] = await Promise.all([
        options.site ? Promise.resolve(options.site) : siteRepo.getSite(siteId),
        calendarRepo.listSubscriptions(siteId),
        includeChargeDetection || options.jobs !== undefined
            ? (options.jobs ?? jobsRepo.listOrSeed(siteId))
            : Promise.resolve<SiteLoadProfile[] | null>(null),
    ]);
    if (!site) return null;

    const siteJson = site.json as { tariff_content_v2?: { currency?: string } } | null | undefined;
    const fallbackCurrencyCode = siteJson?.tariff_content_v2?.currency || 'USD';

    // Plan against the home's aggregate demand. Only the viewer's calendars can
    // trigger a fetch or contribute settings, sync status and troubleshooting.
    const viewerRepo = options.deps?.viewerRepo ?? (options.memberId ? new EvCalendarRepo(undefined, undefined, options.memberId) : null);
    let subscriptions = initialSubscriptions;
    if (subscriptions.length === 0 && !includeChargeDetection) {
        return {
            siteId,
            timeZone: site.timezone,
            currencyCode: fallbackCurrencyCode,
            hasCalendars: false,
            subscriptions: [],
            lastSyncedAt: null,
            syncStatus: null,
            detectedCharge: null,
            vehicles: [],
            billSummary: summarizeBillImpact([], fallbackCurrencyCode),
            generatedAt: now.toISOString(),
        };
    }

    const jobs = initialJobs ?? (await jobsRepo.listOrSeed(siteId));
    const carJobs: SiteLoadProfile[] = jobs.filter(j => j.kind === 'car' && j.carSettings);

    if (subscriptions.length === 0) {
        let detectedCharge: DetectedEvChargePrompt | null = null;
        if (carJobs.length > 0) {
            const [snapshotsByJob, confirmedAnchorsByJob, dismissedEndedAt, recentRows] = await Promise.all([
                socRepo.latestBySite(siteId),
                socRepo.latestConfirmedAnchorsBySite
                    ? socRepo.latestConfirmedAnchorsBySite(siteId)
                    : Promise.resolve(new Map()),
                socRepo.getDismissedChargeEndedAt(siteId),
                readRecentEnergy(siteId, site.timezone, new Date(now.getTime() - DETECT_LOOKBACK_MS), now).catch(() => []),
            ]);
            const socByJob = new Map<string, VehicleCurrentSoc>();
            for (const car of carJobs) {
                socByJob.set(car.id, resolveVehicleCurrentSoc(car, snapshotsByJob.get(car.id) ?? null, now));
            }
            detectedCharge = detectCompletedEvCharge({
                rows: recentRows,
                cars: carJobs,
                socByJob,
                confirmedAnchorByJob: confirmedAnchorsByJob,
                rawSnapshotsByJob: snapshotsByJob,
                dismissedEndedAt,
                now,
            });
        }
        return {
            siteId,
            timeZone: site.timezone,
            currencyCode: fallbackCurrencyCode,
            hasCalendars: false,
            subscriptions: [],
            lastSyncedAt: null,
            syncStatus: null,
            detectedCharge,
            vehicles: [],
            billSummary: summarizeBillImpact([], fallbackCurrencyCode),
            generatedAt: now.toISOString(),
        };
    }

    let visible = viewerRepo ? await viewerRepo.listSubscriptions(siteId) : [];
    const needsStaleSync = options.syncIfStale !== false && shouldSyncSubscriptions(visible, now, site.timezone);
    const shouldBlockForSync = Boolean(
        (options.forceSync && visible.length > 0) || (needsStaleSync && (options.allowBlockingSync !== false || !options.scheduleBackground)),
    );
    const syncPending = Boolean(needsStaleSync && !shouldBlockForSync);

    let syncResult: SiteCalendarSyncResult | undefined;
    let syncFailed = false;
    if (shouldBlockForSync) {
        try {
            syncResult = await syncFn(siteId, undefined, options.forceSync ? { force: true } : undefined);
            subscriptions = await calendarRepo.listSubscriptions(siteId);
            visible = viewerRepo ? await viewerRepo.listSubscriptions(siteId) : [];
        } catch {
            syncFailed = true;
            // Transient sync failures still serve the latest cached forecast.
        }
    } else {
        if (needsStaleSync && options.scheduleBackground) {
            options.scheduleBackground(async () => {
                try {
                    await syncFn(siteId);
                } catch {
                    // Transient background sync failures keep the latest cached forecast.
                }
            });
        }
    }
    if (!shouldBlockForSync || syncFailed || syncResult?.status === 'paused') {
        if (typeof calendarRepo.pruneFinishedTrips === 'function') {
            // Reconcile any completed cached trips into VehicleSocSnapshot even on cached-only reads
            // (e.g. Bill Outlook with `syncIfStale: false`) so finished driving is never dropped silently.
            const pruneCars = carJobs.map(j => ({
                jobId: j.id,
                capacityKwh: j.carSettings!.capacityKwh,
                initialStateOfCharge: j.carSettings!.initialStateOfCharge,
                driving: resolveCarDrivingSettings(j.carSettings!),
                createdAt: j.createdAt ?? null,
            }));
            await calendarRepo.pruneFinishedTrips(siteId, now, pruneCars);
        }
    }

    const needRecentEnergy = includeChargeDetection && carJobs.length > 0;
    const [
        snapshotsByJob,
        confirmedAnchorsByJob,
        trips,
        unavailableUntil,
        dismissedEndedAt,
        billingResult,
        patternEntry,
        forecastResult,
        recentRows,
    ] =
        await Promise.all([
            socRepo.latestBySite(siteId),
            socRepo.latestConfirmedAnchorsBySite
                ? socRepo.latestConfirmedAnchorsBySite(siteId)
                : Promise.resolve(new Map()),
            subscriptions.length > 0 ? calendarRepo.listTripForecasts(siteId, undefined, now) : Promise.resolve<TripForecast[]>([]),
            subscriptions.length > 0 ? calendarRepo.vehicleUnavailability?.(siteId, now) : undefined,
            needRecentEnergy ? socRepo.getDismissedChargeEndedAt(siteId) : Promise.resolve(null),
            options.billing ?? readBilling(siteId, EV_FORECAST_BILLING_OPTIONS),
            options.householdPattern ?? loadPattern({ id: site.id, timezone: site.timezone }, now),
            options.solarForecast ?? getForecast(
                { id: site.id, timezone: site.timezone },
                { now, allowBlockingRefresh: false, scheduleBackground: options.scheduleBackground },
            ),
            needRecentEnergy
                ? readRecentEnergy(siteId, site.timezone, new Date(now.getTime() - DETECT_LOOKBACK_MS), now).catch(() => [])
                : Promise.resolve([]),
        ]);

    const socByJob = new Map<string, VehicleCurrentSoc>();
    for (const car of carJobs) {
        socByJob.set(car.id, resolveVehicleCurrentSoc(car, snapshotsByJob.get(car.id) ?? null, now));
    }

    const detectedCharge = needRecentEnergy
        ? detectCompletedEvCharge({
            rows: recentRows,
            cars: carJobs,
            socByJob,
            confirmedAnchorByJob: confirmedAnchorsByJob,
            rawSnapshotsByJob: snapshotsByJob,
            dismissedEndedAt,
            now,
        })
        : null;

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
    const planningContext = toPlanningContextDTO(patternEntry.pattern, site.timezone, computedAtSec);
    const forecastAgeMs = forecastResult.status === 'ready' ? now.getTime() - forecastResult.fetchedAtSec * 1000 : Infinity;
    const intervals = forecastResult.status === 'ready' && forecastAgeMs >= 0 && forecastAgeMs <= MAXIMUM_USABLE_AGE_MS
        ? forecastResult.intervals
        : null;

    // Share the site's projected export-cushion banks across vehicles so two cars never double-spend
    // the same bank in the Bill Outlook summary.
    const sharedBanksRef: { current: Map<string, number> | null } = { current: null };
    const visibleIds = new Set(visible.map(sub => sub.id));
    const vehicles: VehicleChargePlanDTO[] = subscriptions.length > 0
        ? carJobs.map(car => planVehicleCharges({
            car,
            estimatedSoc: socByJob.get(car.id)!,
            trips,
            visibleSubscriptionIds: visibleIds,
            unavailableUntil: unavailableUntil?.get(car.id),
            timing,
            context: planningContext,
            intervals,
            now,
            billingCycleEndSec,
            timeZone: site.timezone,
            sharedBanksRef,
            confirmedAnchor: confirmedAnchorsByJob.get(car.id) ?? null,
        }))
        : [];

    // Car and trip edits also clear lastParsedAt. Only an actual move
    // invalidates distances, including previously unreachable destinations.
    const hasStaleTripEstimates = carJobs.length > 0 && trips.some(trip =>
        !trip.excluded && trip.homeChanged);
    const latestFetched = visible
        .map(s => s.lastFetchedAt)
        .filter((v): v is string => Boolean(v))
        .sort()
        .pop() ?? null;
    const storedStatus = visible.find(s => s.lastStatus && s.lastStatus !== 'ok' && s.lastStatus !== 'not_modified')?.lastStatus
        ?? visible[0]?.lastStatus
        ?? null;
    const syncStatus = syncFailed ? 'sync_failed'
        : syncResult && syncResult.status !== 'ok' && syncResult.status !== 'not_modified'
            ? syncResult.status : storedStatus;
    const feedback = calendarFeedback({
        status: syncPending ? 'pending' : syncStatus,
        needsDefault: carJobs.length > 1 && !carJobs.some(job => job.carSettings?.isDefaultCalendarCar)
            && visible.some(sub => !sub.taggedOnly),
        taggedOnly: visible.every(sub => sub.taggedOnly),
        multipleCars: carJobs.length > 1,
        upcoming: trips.filter(trip => visibleIds.has(trip.subscriptionId) && Date.parse(trip.endAt) > now.getTime()),
        syncResult,
    });

    return {
        siteId,
        timeZone: site.timezone,
        currencyCode,
        hasCalendars: subscriptions.length > 0,
        subscriptions: visible,
        lastSyncedAt: latestFetched,
        syncStatus,
        hasStaleTripEstimates,
        calendarSummary: visible.length ? feedback.summary : undefined,
        ...(visible.length && feedback.advice ? { calendarAdvice: feedback.advice } : {}),
        detectedCharge,
        vehicles: vehicles.map(forForecastClients),
        billSummary: summarizeBillImpact(vehicles, currencyCode),
        generatedAt: now.toISOString(),
        ...(syncPending ? { syncPending: true } : {}),
    };
}
