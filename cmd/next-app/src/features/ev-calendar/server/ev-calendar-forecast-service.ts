import { calendarFeedback } from '../presentation/calendar-feedback';
import { calendarCars } from '../domain/calendar-cars';
import { forecastCharges } from '../domain/forecast-charges';
import type { EvCalendarForecastDTO } from '../contracts/forecast';
import { calendarRefresh } from '../domain/calendar-refresh';
import { readCurrentBilling } from '@/features/billing/server/current-billing-service';
import type { SiteWithTariffs } from '@/lib/db-types';
import { createEnergyRepo } from '@/lib/energy-repo-factory';
import type { CachedHouseholdPattern } from '@/features/load-planning/domain/household-pattern';
import { loadHouseholdPatternForSite } from '@/features/load-planning/server/household-pattern-service';
import { recordEvStage, timeEvStage } from '@/lib/observability';
import { SiteRepo } from '@/lib/site-repo';
import type { SiteLoadProfile } from '@/features/load-planning/domain/jobs';
import { SmartShiftJobsRepo } from '@/features/load-planning/server/jobs-repo';
import {
    getSolarForecastForSite,
    type SolarForecastResult,
} from '@/features/solar/server/solar-forecast-service';
import { EV_FORECAST_BILLING_OPTIONS, planHousehold, planningRates } from '../planning/timeline-inputs';
import { defaultCalendarSyncDeps, syncSiteCalendars, type CalendarSyncDeps, type SiteCalendarSyncResult } from './calendar-sync-service';
import { EvCalendarRepo } from './ev-calendar-repo';
import type { TripForecast } from '../contracts/calendar';
import { detectCompletedEvCharge } from '../domain/ev-charge-detection';
import { resolveVehicleCurrentSoc } from '../domain/vehicle-soc';
import { VehicleSocRepo } from './vehicle-soc-repo';
import type { VehicleCurrentSoc, VehicleSocSnapshot } from '../contracts/vehicle';

const DETECT_LOOKBACK_MS = 48 * 60 * 60 * 1000;

export { EV_FORECAST_BILLING_OPTIONS } from '../planning/timeline-inputs';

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
        timeEvStage('subscriptionsMs', () => calendarRepo.listSubscriptions(siteId)),
        includeChargeDetection || options.jobs !== undefined
            ? timeEvStage('jobsMs', () => options.jobs ?? jobsRepo.listOrSeed(siteId))
            : Promise.resolve<SiteLoadProfile[] | null>(null),
    ]);
    if (!site) return null;

    const siteJson = site.json as { tariff_content_v2?: { currency?: string } } | null | undefined;
    const fallbackCurrencyCode = siteJson?.tariff_content_v2?.currency || 'USD';

    // Plan against the home's aggregate demand. Only the viewer's calendars can
    // trigger a fetch or contribute settings, sync status and troubleshooting.
    const viewerRepo = options.deps?.viewerRepo ?? (options.memberId ? new EvCalendarRepo(undefined, undefined, options.memberId) : null);
    let subscriptions = initialSubscriptions;
    // Headless reads with no calendars never need to seed jobs.
    const jobs = initialJobs ?? (subscriptions.length ? await timeEvStage('jobsMs', () => jobsRepo.listOrSeed(siteId)) : []);
    const carJobs = jobs.filter(job => job.kind === 'car' && job.carSettings);
    const timeZone = site.timezone;

    // Meter history is independent of calendar writes. Observe failures immediately
    // even if a later calendar read fails before we reach loadVehicleCharge.
    const recentEnergy = includeChargeDetection && carJobs.length > 0
        ? timeEvStage('energyMs', () => readRecentEnergy(
            siteId, timeZone, new Date(now.getTime() - DETECT_LOOKBACK_MS), now,
        )).catch(() => [])
        : [];

    // Call after any sync or pruning so completed drives are reflected in both
    // the planner and the charge prompt. A prompt can also exist without feeds.
    async function loadVehicleCharge() {
        const socByJob = new Map<string, VehicleCurrentSoc>();
        const emptyAnchors = new Map<string, VehicleSocSnapshot>();
        if (!carJobs.length) return { socByJob, confirmedAnchorsByJob: emptyAnchors, detectedCharge: null };

        const [snapshotsByJob, confirmedAnchorsByJob, dismissedEndedAt, rows] = await Promise.all([
            socRepo.latestBySite(siteId),
            socRepo.latestConfirmedAnchorsBySite?.(siteId) ?? emptyAnchors,
            includeChargeDetection ? socRepo.getDismissedChargeEndedAt(siteId) : null,
            recentEnergy,
        ]);
        for (const car of carJobs) {
            socByJob.set(car.id, resolveVehicleCurrentSoc(car, snapshotsByJob.get(car.id) ?? null, now));
        }
        const detectedCharge = includeChargeDetection ? detectCompletedEvCharge({
            rows, cars: carJobs, socByJob, confirmedAnchorByJob: confirmedAnchorsByJob,
            rawSnapshotsByJob: snapshotsByJob, dismissedEndedAt, now,
        }) : null;
        return { socByJob, confirmedAnchorsByJob, detectedCharge };
    }

    const vehicleCharge = () => timeEvStage('vehicleMs', loadVehicleCharge);
    if (subscriptions.length === 0) {
        const detectedCharge = includeChargeDetection ? (await vehicleCharge()).detectedCharge : null;
        return {
            siteId,
            timeZone: site.timezone,
            currencyCode: fallbackCurrencyCode,
            hasCalendars: false,
            subscriptions: [],
            lastSyncedAt: null,
            syncStatus: null,
            detectedCharge,
            ...forecastCharges([], fallbackCurrencyCode),
            generatedAt: now.toISOString(),
        };
    }

    let visible = viewerRepo ? await timeEvStage('viewerMs', () => viewerRepo.listSubscriptions(siteId)) : [];
    const refresh = calendarRefresh(visible, now, site.timezone, options);
    const syncPending = refresh === 'background';

    let syncResult: SiteCalendarSyncResult | undefined;
    let syncFailed = false;
    if (refresh === 'blocking') {
        const start = performance.now();
        try {
            syncResult = await syncFn(siteId, undefined, options.forceSync ? { force: true } : undefined);
            subscriptions = await calendarRepo.listSubscriptions(siteId);
            visible = viewerRepo ? await viewerRepo.listSubscriptions(siteId) : [];
        } catch {
            syncFailed = true;
            // Transient sync failures still serve the latest cached forecast.
        } finally {
            recordEvStage('syncMs', start);
        }
    } else if (syncPending) {
        options.scheduleBackground?.(async () => {
            try {
                await syncFn(siteId);
            } catch {
                // Transient background sync failures keep the latest cached forecast.
            }
        });
    }
    if (refresh !== 'blocking' || syncFailed || syncResult?.status === 'paused') {
        if (typeof calendarRepo.pruneFinishedTrips === 'function') {
            // Reconcile any completed cached trips into VehicleSocSnapshot even on cached-only reads
            // (e.g. Bill Outlook with `syncIfStale: false`) so finished driving is never dropped silently.
            const pruneCars = calendarCars(carJobs, 'subscription');
            await timeEvStage('pruneMs', () => calendarRepo.pruneFinishedTrips!(siteId, now, pruneCars, 'forecast'));
        }
    }

    const [
        { socByJob, confirmedAnchorsByJob, detectedCharge },
        trips, unavailableUntil, billingResult, patternEntry, forecastResult,
    ] = await Promise.all([
        vehicleCharge(),
        subscriptions.length > 0 ? timeEvStage('tripsMs', () => calendarRepo.listTripForecasts(siteId, undefined, now)) : Promise.resolve<TripForecast[]>([]),
        subscriptions.length > 0 && calendarRepo.vehicleUnavailability
            ? timeEvStage('unavailabilityMs', () => calendarRepo.vehicleUnavailability!(siteId, now))
            : undefined,
        timeEvStage('billingMs', () => options.billing ?? readBilling(siteId, EV_FORECAST_BILLING_OPTIONS)),
        timeEvStage('patternMs', () => options.householdPattern ?? loadPattern({ id: site.id, timezone: site.timezone }, now)),
        timeEvStage('solarMs', () => options.solarForecast ?? getForecast(
            { id: site.id, timezone: site.timezone },
            { now, allowBlockingRefresh: false, scheduleBackground: options.scheduleBackground },
        )).catch(() => ({ status: 'none' as const })),
    ]);

    const planStart = performance.now();
    const { currencyCode, ...pricing } = planningRates(trips, site.timezone, now, billingResult, patternEntry, forecastResult);
    const visibleIds = new Set(visible.map(sub => sub.id));
    const vehicles = subscriptions.length > 0 ? planHousehold(carJobs.map(car => ({
        car, estimatedSoc: socByJob.get(car.id)!, trips, visibleSubscriptionIds: visibleIds,
        unavailableUntil: unavailableUntil?.get(car.id), ...pricing, now, timeZone: site.timezone,
        confirmedAnchor: confirmedAnchorsByJob.get(car.id) ?? null,
    }))) : [];

    recordEvStage('planMs', planStart);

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
    const feedback = visible.length ? calendarFeedback({
        status: syncPending ? 'pending' : syncStatus,
        needsDefault: carJobs.length > 1 && !carJobs.some(job => job.carSettings?.isDefaultCalendarCar)
            && visible.some(sub => !sub.taggedOnly),
        taggedOnly: visible.every(sub => sub.taggedOnly),
        multipleCars: carJobs.length > 1,
        upcoming: trips.filter(trip => visibleIds.has(trip.subscriptionId) && Date.parse(trip.endAt) > now.getTime()),
        // A feed can disappear while sync is running. Its diagnostics no longer
        // belong in the viewer's response, even if the household still uses it.
        stats: syncResult?.subscriptions.filter(sub => visibleIds.has(sub.subscriptionId)).map(sub => sub.stats),
    }) : undefined;

    return {
        siteId,
        timeZone: site.timezone,
        currencyCode,
        hasCalendars: subscriptions.length > 0,
        subscriptions: visible,
        lastSyncedAt: latestFetched,
        syncStatus,
        hasStaleTripEstimates,
        calendarSummary: feedback?.summary,
        ...(feedback?.advice ? { calendarAdvice: feedback.advice } : {}),
        detectedCharge,
        ...forecastCharges(vehicles, currencyCode),
        generatedAt: now.toISOString(),
        ...(syncPending ? { syncPending: true } : {}),
    };
}
