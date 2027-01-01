import { describe, expect, it, vi } from 'vitest';
import { observePage } from '@/lib/observability';
import { loadTimingHorizonEnd } from '@/features/billing/domain/mobile-bill-summary';
import type { SiteLoadProfile } from '@/features/load-planning/domain/jobs';
import { getEvCalendarForecastForSite, type EvCalendarForecastOptions } from './ev-calendar-forecast-service';

vi.mock('@/lib/db', () => ({ pool: {} }));

function scenario(rateEnd = '2026-12-09T04:00:00Z') {
    const now = new Date('2026-12-07T16:00:00Z');
    const syncCalendars = vi.fn().mockResolvedValue({ status: 'ok', subscriptions: [] });
    const pruneFinishedTrips = vi.fn(async () => 0);
    const jobs: SiteLoadProfile[] = [{
        id: 'car-1',
        name: 'Ioniq 5',
        kind: 'car',
        energyKwh: 30,
        durationHours: 4,
        sortOrder: 0,
        isSelected: true,
        isLastEv: true,
        carSettings: {
            capacityKwh: 77,
            initialStateOfCharge: 40,
            targetStateOfCharge: 80,
            chargingLevel: 'level2',
            efficiencyMiPerKwh: 3.5,
            chargingEfficiency: 0.9,
            comfortFloorPct: 20,
        },
    }];

    const options: EvCalendarForecastOptions = {
        now,
        deps: {
            siteRepo: {
                getSite: async () => ({
                    id: 'site-1',
                    name: 'Home',
                    timezone: 'America/Los_Angeles',
                    installed: new Date('2024-01-01T00:00:00Z'),
                    updated: now,
                    json: null,
                    billing_start_day: 1,
                    tariffs: [],
                }),
            },
            jobsRepo: { listOrSeed: async () => jobs },
            calendarRepo: {
                forecastSubscriptions: async () => ({ hasCalendars: true, visible: [{
                    id: 'sub-1',
                    siteId: 'site-1',
                    label: 'Family',
                    urlHost: 'calendar.example.com',
                    taggedOnly: false,
                    maxRoundTripMiles: 300,
                    lastFetchedAt: '2026-12-07T15:58:00Z',
                    lastParsedAt: '2026-12-07T15:58:00Z',
                    lastStatus: 'ok',
                    createdAt: '2026-12-01T00:00:00Z',
                    updatedAt: '2026-12-07T15:58:00Z',
                }] }),
                listTripForecasts: async () => [{
                    id: 1,
                    subscriptionId: 'sub-1',
                    vehicleJobId: 'car-1',
                    eventUidHash: 'hash-1',
                    date: '2026-12-08',
                    startAt: '2026-12-08T17:00:00Z',
                    endAt: '2026-12-08T18:00:00Z',
                    displayTitle: 'Work',
                    distanceMiles: 90,
                    estimatedWallKwh: 28.5,
                    chainedFromPrevious: false,
                    excluded: false,
                    skipReason: null,
                }],
                pruneFinishedTrips,
            },
            socRepo: {
                forecastChargeState: async () => ({
                    snapshotsByJob: new Map([
                        ['car-1', {
                            id: 1,
                            vehicleJobId: 'car-1',
                            socPct: 40,
                            source: 'estimated_drift',
                            confidence: 'estimated',
                            recordedAt: '2026-12-07T08:00:00Z',
                        }],
                    ]),
                    confirmedAnchorsByJob: new Map(),
                    dismissedEndedAt: null,
                }),
            },
            syncCalendars,
            readBilling: async () => ({
                status: 'current',
                energyDataThrough: now,
                summary: {
                    version: 1,
                    site: { id: 'site-1', name: 'Home', timezone: 'America/Los_Angeles' },
                    currentBill: {
                        estimatedCost: 25,
                        currency: 'USD',
                        cycleStart: '2026-12-01T08:00:00Z',
                        cycleEnd: '2027-01-01T08:00:00Z',
                        periods: [],
                    },
                    loadTiming: {
                        hasTariff: true,
                        hasCycleData: true,
                        activeIsCheapest: false,
                        periods: [
                            { name: 'OFF_PEAK', marginalCost: 0.15, basis: 'buy' as const, cycleNetExportKwh: 0, isActive: false, nextStartPhrase: null, buyRate: 0.15, sellRate: 0.05 },
                            { name: 'ON_PEAK', marginalCost: 0.45, basis: 'buy' as const, cycleNetExportKwh: 0, isActive: true, nextStartPhrase: null, buyRate: 0.45, sellRate: 0.08 },
                        ],
                        pricingPeriods: [
                            { name: 'OFF_PEAK', marginalCost: 0.15, basis: 'buy' as const, cycleNetExportKwh: 0, isActive: false, nextStartPhrase: null, buyRate: 0.15, sellRate: 0.05 },
                            { name: 'ON_PEAK', marginalCost: 0.45, basis: 'buy' as const, cycleNetExportKwh: 0, isActive: true, nextStartPhrase: null, buyRate: 0.45, sellRate: 0.08 },
                        ],
                        tariffTimeline: [
                            {
                                start: '2026-12-07T16:00:00Z',
                                end: '2026-12-08T04:00:00Z',
                                periodKey: 'ON_PEAK',
                                tariffName: 'Standard',
                                name: 'On-Peak',
                                buyRate: 0.45,
                                sellRate: 0.08,
                            },
                            {
                                start: '2026-12-08T04:00:00Z',
                                end: rateEnd,
                                periodKey: 'OFF_PEAK',
                                tariffName: 'Standard',
                                name: 'Off-Peak',
                                buyRate: 0.15,
                                sellRate: 0.05,
                            },
                        ],
                        nextCheaper: null,
                        nextCheaperPhrase: null,
                        nextStartPhraseByKey: {},
                    },
                    sources: { calculatedAt: now.toISOString(), energyDataThrough: now.toISOString() },
                },
            }),
            loadPattern: async () => ({
                computedAt: now.toISOString(),
                pattern: {
                    availability: 'unavailable',
                    unavailableReason: 'insufficient-history',
                    usableDayCount: 0,
                    historyStart: now.toISOString(),
                    historyEnd: now.toISOString(),
                    slots: [],
                    gridHistory: { usableDayCount: 0, historyStart: now.toISOString(), historyEnd: now.toISOString() },
                },
            }),
            getForecast: async () => ({ status: 'none' }),
            readRecentEnergy: async () => [],
        },
    };
    return { now, jobs, syncCalendars, pruneFinishedTrips, options };
}

describe('getEvCalendarForecastForSite', () => {
    it('starts energy history before pruning but reads battery state only afterwards', async () => {
        const { options, pruneFinishedTrips } = scenario();
        const energy = vi.fn(async () => []);
        options.deps!.readRecentEnergy = energy;
        const snapshots = vi.spyOn(options.deps!.socRepo!, 'forecastChargeState');
        await getEvCalendarForecastForSite('site-1', options);
        expect(energy).toHaveBeenCalledTimes(1);
        expect(energy).toHaveBeenCalledBefore(pruneFinishedTrips);
        expect(pruneFinishedTrips).toHaveBeenCalledBefore(snapshots);
    });

    it('records only elapsed stages on the page and omits work skipped without subscriptions', async () => {
        const info = vi.spyOn(console, 'info').mockImplementation(() => {});
        try {
            const { options } = scenario();
            const render = observePage('/site/[id]', () => getEvCalendarForecastForSite('site-1', options));
            await render();
            options.deps!.calendarRepo!.forecastSubscriptions = async () => ({ hasCalendars: false, visible: [] });
            options.includeChargeDetection = false;
            await render();
            const events = info.mock.calls.filter(([name]) => name === 'page.completed').map(([, data]) => data.ev);
            const ms = expect.any(Number);
            expect(events[0]).toMatchObject({
                subscriptionsMs: ms, energyMs: ms, jobsMs: ms, pruneMs: ms, vehicleMs: ms,
                tripsMs: ms, billingMs: ms, patternMs: ms, solarMs: ms, planMs: ms,
            });
            expect(Object.values(events[0]).every(Number.isFinite)).toBe(true);
            expect(events[1]).toEqual({ subscriptionsMs: ms });
        } finally {
            info.mockRestore();
        }
    });

    it.each([true, false])('reports unrefreshed household distances without exposing the owner (viewer calendar %s)', async owns => {
        const { options } = scenario();
        const repo = options.deps!.calendarRepo!;
        const [owner] = (await repo.forecastSubscriptions('site-1')).visible;
        const visible = owns ? [{ ...owner, id: 'mine' }] : [];
        options.deps!.calendarRepo!.forecastSubscriptions = async () => ({ hasCalendars: true, visible });
        const [trip] = await repo.listTripForecasts('site-1');
        // An edit can force a reparse without changing any distances.
        expect((await getEvCalendarForecastForSite('site-1', options))?.hasStaleTripEstimates).toBe(false);
        repo.listTripForecasts = async () => [{ ...trip, homeChanged: true }];
        const stale = await getEvCalendarForecastForSite('site-1', options);
        expect(stale?.subscriptions).toEqual(visible);
        expect(stale?.syncStatus).toBe(owns ? 'ok' : null);
        expect(stale?.hasStaleTripEstimates).toBe(true);
        repo.listTripForecasts = async () => [trip];
        expect((await getEvCalendarForecastForSite('site-1', options))?.hasStaleTripEstimates).toBe(false);
    });

    it.each(['over_driving_limit', 'location_not_found', null] as const)(
        'requires a new household estimate for a distance-less trip (%s) after moving', async skipReason => {
            const { options, jobs } = scenario();
            const repo = options.deps!.calendarRepo!;
            const [owner] = (await repo.forecastSubscriptions('site-1')).visible;
            const [trip] = await repo.listTripForecasts('site-1');
            const mine = { ...owner, id: 'mine' };
            options.deps!.calendarRepo!.forecastSubscriptions = async () => ({ hasCalendars: true, visible: [mine] });
            const skipped = { ...trip, homeChanged: true, skipReason, distanceMiles: null };
            repo.listTripForecasts = async () => [skipped];
            const result = await getEvCalendarForecastForSite('site-1', options);
            expect(result?.subscriptions).toEqual([mine]);
            expect(result?.hasStaleTripEstimates).toBe(true);
            repo.listTripForecasts = async () => [{ ...skipped, excluded: true }];
            expect((await getEvCalendarForecastForSite('site-1', options))?.hasStaleTripEstimates).toBe(false);
            jobs.length = 0;
            repo.listTripForecasts = async () => [skipped];
            expect((await getEvCalendarForecastForSite('site-1', options))?.hasStaleTripEstimates).toBe(false);
        },
    );

    it('keeps fresh driving estimates usable when another feed failed and its routes were cleared', async () => {
        const { options, syncCalendars } = scenario();
        const repo = options.deps!.calendarRepo!;
        const [healthy] = (await repo.forecastSubscriptions('site-1')).visible;
        const broken = { ...healthy, id: 'broken', lastParsedAt: null, lastStatus: 'http_error' };
        repo.forecastSubscriptions = async () => ({ hasCalendars: true, visible: [{ ...healthy, lastParsedAt: null }, broken] });
        syncCalendars.mockImplementation(async () => {
            repo.forecastSubscriptions = async () => ({ hasCalendars: true, visible: [healthy, broken] });
            return { status: 'ok', subscriptions: [] };
        });
        const forecast = await getEvCalendarForecastForSite('site-1', options);
        expect(forecast?.syncStatus).toBe('http_error');
        expect(forecast?.hasStaleTripEstimates).toBe(false);
        expect(forecast!.vehicles[0].total10DayWallKwh).toBeGreaterThan(0);
    });

    it('keeps shared energy planning but hides other calendar metadata and refuses forced fetches', async () => {
        const { syncCalendars, options } = scenario();
        options.deps!.calendarRepo!.forecastSubscriptions = async () => ({ hasCalendars: true, visible: [] });
        const forecast = await getEvCalendarForecastForSite('site-1', { ...options, forceSync: true });
        expect(forecast?.hasCalendars).toBe(true);
        expect(forecast?.subscriptions.length).toBe(0);
        expect(forecast?.lastSyncedAt).toBeNull();
        expect(forecast?.calendarSummary).toBeUndefined();
        expect(syncCalendars.mock.calls.length).toBe(0);
    });
    it('counts only visible trips while preserving household demand and charging plans', async () => {
        const { options } = scenario();
        const repo = options.deps!.calendarRepo!;
        const [trip] = await repo.listTripForecasts('site-1');
        repo.listTripForecasts = async () => [
            { ...trip, departAt: '2026-12-08T16:00:00Z' },
            { ...trip, id: 2, date: '2026-12-07', departAt: '2026-12-07T15:30:00Z',
                startAt: '2026-12-07T15:45:00Z', endAt: '2026-12-07T17:00:00Z' },
            { ...trip, id: 3, departAt: null },
        ];
        const owner = (await getEvCalendarForecastForSite('site-1', options))!.vehicles[0];
        options.deps!.calendarRepo!.forecastSubscriptions = async () => ({ hasCalendars: true, visible: [] });
        const viewer = (await getEvCalendarForecastForSite('site-1', options))!.vehicles[0];
        expect(owner.dailyTotals[0].tripCount).toBe(1);
        expect(owner.dailyTotals[1].tripCount).toBe(2);
        expect(viewer.dailyTotals[0].tripCount).toBe(0);
        expect(viewer.dailyTotals[1].tripCount).toBe(1);
        expect(viewer.dailyTotals[0].totalWallKwh).toBeLessThan(owner.dailyTotals[0].totalWallKwh);
        expect(viewer.dailyTotals[1].totalWallKwh).toBeLessThan(owner.dailyTotals[1].totalWallKwh);
        expect(viewer.total10DayWallKwh > 0 && viewer.total10DayWallKwh === owner.total10DayWallKwh).toBe(true);
        expect(JSON.stringify(viewer.charge1) === JSON.stringify(owner.charge1)).toBe(true);
    });

    it('groups shared trips and energy by local departure across midnight without exposing appointment day', async () => {
        const { options, jobs } = scenario();
        jobs[0].carSettings!.dailyBaselineMiles = 0;
        const repo = options.deps!.calendarRepo!;
        const [trip] = await repo.listTripForecasts('site-1');
        // Both timestamps are Tuesday UTC. In Los Angeles the departure is still Monday.
        repo.listTripForecasts = async () => [{ ...trip, departAt: '2026-12-08T07:45:00Z',
            startAt: '2026-12-08T08:15:00Z', endAt: '2026-12-08T09:00:00Z' }];
        const owner = (await getEvCalendarForecastForSite('site-1', options))!.vehicles[0];
        options.deps!.calendarRepo!.forecastSubscriptions = async () => ({ hasCalendars: true, visible: [] });
        const viewer = (await getEvCalendarForecastForSite('site-1', options))!.vehicles[0];
        expect(owner.dailyTotals[1].tripCount).toBe(1);
        expect(viewer.dailyTotals[0].tripCount).toBe(1);
        expect(viewer.dailyTotals[1].tripCount).toBe(0);
        const [overnight] = await repo.listTripForecasts('site-1');
        repo.listTripForecasts = async () => [{ ...overnight, date: '2026-12-07', startAt: '2026-12-08T07:55:00Z' }];
        const sameDay = (await getEvCalendarForecastForSite('site-1', options))!.vehicles[0];
        expect(owner.coveredDays).toBe(1);
        expect(viewer.coveredDays).toBe(sameDay.coveredDays);
        expect(viewer.coveredDays).toBe(0);
        expect(viewer.charge1 !== null).toBe(true);
        expect(viewer.charge1?.coveredThroughDate).toBe(sameDay.charge1?.coveredThroughDate);
        expect(viewer.dailyTotals[0].totalWallKwh).toBe(28.5);
        expect(viewer.dailyTotals[1].totalWallKwh).toBe(0);
        expect(viewer.total10DayWallKwh).toBe(owner.total10DayWallKwh);
        expect(JSON.stringify(viewer.charge1) === JSON.stringify(owner.charge1)).toBe(true);
    });

    it('keeps the legacy stop warning while pricing the optional home top-up once', async () => {
        const { options } = scenario('2026-12-18T08:00:00Z');
        const repo = options.deps!.calendarRepo!;
        const [trip] = await repo.listTripForecasts('site-1');
        repo.listTripForecasts = async () => [{ ...trip, estimatedWallKwh: 120 }];
        const forecast = (await getEvCalendarForecastForSite('site-1', options))!;
        const car = forecast.vehicles[0];
        // Legacy iOS checks charge1 before looking at status.
        expect(car.charge1 ? 'covered_by_charge' : car.status).toBe('exceeds_capacity');
        expect(car.stopCharge).toMatchObject({ needsChargingStop: true, toSocPct: 100 });
        expect(forecast.billSummary.totalPlannedWallKwh).toBe(car.stopCharge!.wallKwh);
    });

    it.each([8, 28])('keeps dependent stop windows out of both legacy slots after %i kWh', async firstKwh => {
        const { options, jobs } = scenario('2026-12-18T08:00:00Z');
        jobs[0].carSettings!.dailyBaselineMiles = 0;
        const repo = options.deps!.calendarRepo!;
        const [trip] = await repo.listTripForecasts('site-1');
        repo.listTripForecasts = async () => [
            { ...trip, estimatedWallKwh: firstKwh },
            { ...trip, id: 2, estimatedWallKwh: 120, startAt: '2026-12-08T22:00:00Z', endAt: '2026-12-08T23:00:00Z' },
        ];
        const forecast = (await getEvCalendarForecastForSite('site-1', options))!;
        const car = forecast.vehicles[0];
        const legacy = [car.charge1, car.charge2].filter(Boolean);
        expect(legacy).toHaveLength(firstKwh === 8 ? 0 : 1);
        expect(car.charge2).toBeNull();
        if (firstKwh === 8) expect(car.status).toBe('exceeds_capacity');
        const sessions = [car.charge1 ?? car.stopCharge!, ...car.additionalCharges ?? []];
        expect(sessions.length).toBeGreaterThanOrEqual(2);
        expect(sessions.at(-1)?.needsChargingStop).toBe(true);
        expect(sessions.at(-1)?.toSocPct).toBe(100);
        expect(sessions.map(c => c.startAt)).toEqual(sessions.map(c => c.startAt).sort());
        expect(forecast.billSummary.totalPlannedWallKwh)
            .toBeCloseTo(sessions.reduce((sum, c) => sum + c.wallKwh, 0), 1);
        expect(forecast.billSummary.totalEstimatedCost)
            .toBeCloseTo(sessions.reduce((sum, c) => sum + c.estimatedCost, 0), 2);
    });

    it('counts every rolling home charge once for a member without calendars', async () => {
        const { options, jobs } = scenario('2026-12-18T08:00:00Z');
        jobs[0].carSettings!.dailyBaselineMiles = 0;
        const repo = options.deps!.calendarRepo!;
        const [trip] = await repo.listTripForecasts('site-1');
        repo.listTripForecasts = async () => ['08', '09', '10', '11'].map((day, index) => ({
            ...trip, id: index + 1, date: `2026-12-${day}`, estimatedWallKwh: 50,
            departAt: `2026-12-${day}T16:00:00Z`, startAt: `2026-12-${day}T17:00:00Z`,
            endAt: `2026-12-${day}T18:00:00Z`,
        }));
        options.deps!.calendarRepo!.forecastSubscriptions = async () => ({ hasCalendars: true, visible: [] });
        const forecast = (await getEvCalendarForecastForSite('site-1', options))!;
        const car = forecast.vehicles[0];
        const sessions = [car.charge1!, car.charge2!, ...(car.additionalCharges ?? [])];
        expect(sessions).toHaveLength(4);
        expect(forecast.subscriptions).toEqual([]);
        expect(forecast.billSummary.totalPlannedWallKwh)
            .toBeCloseTo(sessions.reduce((sum, charge) => sum + charge.wallKwh, 0), 1);
        expect(forecast.billSummary.totalEstimatedCost)
            .toBeCloseTo(sessions.reduce((sum, charge) => sum + charge.estimatedCost, 0), 2);
        expect(JSON.stringify(forecast)).not.toContain(trip.displayTitle);
    });

    it('returns headless-safe forecast with detected charge and no per-trip distances', async () => {
        const { syncCalendars, pruneFinishedTrips, options } = scenario();
        const forecast = await getEvCalendarForecastForSite('site-1', options);

        expect(syncCalendars).not.toHaveBeenCalled();
        expect(pruneFinishedTrips).toHaveBeenCalledTimes(1);
        expect(forecast).not.toBeNull();
        expect(forecast!.hasCalendars).toBe(true);
        expect(forecast!.vehicles).toHaveLength(1);
        expect(forecast!.vehicles[0].charge1).not.toBeNull();
        expect(forecast!.billSummary.hasPlannedCharges).toBe(true);
        // DPLA Attachment 6 §2.4: headless forecast must not contain per-trip distances or titles
        expect(JSON.stringify(forecast)).not.toContain('distanceMiles');
        expect(JSON.stringify(forecast)).not.toContain('Work');
    });

    it('uses a billing read the caller already started instead of reading the bill again', async () => {
        const { options } = scenario();
        const billing = options.deps!.readBilling!('site-1', {});
        const readBilling = vi.fn();
        const forecast = await getEvCalendarForecastForSite('site-1', {
            ...options,
            billing,
            deps: { ...options.deps, readBilling },
        });
        expect(readBilling).not.toHaveBeenCalled();
        expect(forecast!.billSummary.hasPlannedCharges).toBe(true);
    });

    it('extends loadTimingHorizonEnd through the requested EV forecast lookahead days', () => {
        const now = new Date('2026-12-07T18:00:00Z');
        const cycleEnd = new Date('2026-12-09T08:00:00Z'); // 2 days away
        const horizon = loadTimingHorizonEnd(now, cycleEnd, false, 11);
        expect(horizon.getTime()).toBe(now.getTime() + 11 * 24 * 60 * 60 * 1000);
    });

    it('serves cached forecast and schedules background sync when allowBlockingSync is false', async () => {
        const { syncCalendars, options } = scenario();
        const scheduled: Array<() => Promise<void>> = [];
        const staleSub = {
            ...((await options.deps!.calendarRepo!.forecastSubscriptions('site-1')).visible)[0],
            lastFetchedAt: '2026-12-07T10:00:00Z',
            lastParsedAt: '2026-12-07T10:00:00Z',
        };
        const forecast = await getEvCalendarForecastForSite('site-1', {
            ...options,
            syncIfStale: true,
            allowBlockingSync: false,
            scheduleBackground: (fn) => { scheduled.push(fn); },
            deps: {
                ...options.deps,
                calendarRepo: {
                    ...options.deps!.calendarRepo!,
                    forecastSubscriptions: async () => ({ hasCalendars: true, visible: [staleSub] }),
                },
            },
        });

        expect(forecast?.hasCalendars).toBe(true);
        expect(forecast?.syncPending).toBe(true);
        expect(syncCalendars).not.toHaveBeenCalled();
        expect(scheduled).toHaveLength(1);
        await scheduled[0]();
        expect(syncCalendars).toHaveBeenCalledTimes(1);
    });

    it('short-circuits without billing, pattern, forecast, or energy reads when there are no calendars and charge detection is off', async () => {
        const { options } = scenario();
        const readBilling = vi.fn();
        const loadPattern = vi.fn();
        const getForecast = vi.fn();
        const readRecentEnergy = vi.fn();
        const listOrSeed = vi.fn();

        const forecast = await getEvCalendarForecastForSite('site-1', {
            ...options,
            syncIfStale: false,
            includeChargeDetection: false,
            deps: {
                ...options.deps,
                jobsRepo: { listOrSeed },
                calendarRepo: {
                    ...options.deps!.calendarRepo!,
                    forecastSubscriptions: async () => ({ hasCalendars: false, visible: [] }),
                },
                readBilling,
                loadPattern,
                getForecast,
                readRecentEnergy,
            },
        });

        expect(forecast).not.toBeNull();
        expect(forecast!.hasCalendars).toBe(false);
        expect(forecast!.detectedCharge).toBeNull();
        expect(listOrSeed).not.toHaveBeenCalled();
        expect(readBilling).not.toHaveBeenCalled();
        expect(loadPattern).not.toHaveBeenCalled();
        expect(getForecast).not.toHaveBeenCalled();
        expect(readRecentEnergy).not.toHaveBeenCalled();
    });

    it('skips all battery reads for a calendar household without cars', async () => {
        const { options } = scenario();
        const forecastChargeState = vi.fn();
        const readRecentEnergy = vi.fn();
        const forecast = await getEvCalendarForecastForSite('site-1', {
            ...options, jobs: Promise.resolve([]), syncIfStale: false,
            deps: {
                ...options.deps, readRecentEnergy,
                socRepo: { forecastChargeState },
            },
        });
        expect(forecast?.hasCalendars).toBe(true);
        expect(forecast?.vehicles).toEqual([]);
        expect(forecast?.detectedCharge).toBeNull();
        for (const read of [forecastChargeState, readRecentEnergy]) {
            expect(read).not.toHaveBeenCalled();
        }
    });

    it('skips 48h energy reads when includeChargeDetection is false even with calendars', async () => {
        const { options } = scenario();
        const readRecentEnergy = vi.fn();
        const forecast = await getEvCalendarForecastForSite('site-1', {
            ...options,
            syncIfStale: false,
            includeChargeDetection: false,
            deps: { ...options.deps, readRecentEnergy },
        });
        expect(forecast?.billSummary.hasPlannedCharges).toBe(true);
        expect(forecast?.detectedCharge).toBeNull();
        expect(readRecentEnergy).not.toHaveBeenCalled();
    });
});

describe('calendar feedback', () => {
    it('keeps the trip count and warns when untagged drives have no car', async () => {
        const { jobs, options } = scenario();
        jobs.push({ ...jobs[0], id: 'car-2' });
        const forecast = await getEvCalendarForecastForSite('site-1', options);
        expect(forecast?.calendarSummary).toContain('1 upcoming trip across all cars.');
        expect(forecast?.calendarSummary).toContain('Choose a default car');
        jobs[0].carSettings!.isDefaultCalendarCar = true;
        const updated = await getEvCalendarForecastForSite('site-1', options);
        expect(updated?.calendarSummary).not.toContain('Choose a default car');
    });

    it('sends advice apart from the trip count, and none when nothing needs doing', async () => {
        const { jobs, options, syncCalendars } = scenario();
        expect(await getEvCalendarForecastForSite('site-1', options)).not.toHaveProperty('calendarAdvice');

        jobs.push({ ...jobs[0], id: 'car-2' });
        expect((await getEvCalendarForecastForSite('site-1', options))?.calendarAdvice)
            .toBe('Choose a default car in Smart Shift → Manage Jobs to include untagged events.');

        jobs[0].carSettings!.isDefaultCalendarCar = true;
        options.deps!.calendarRepo!.listTripForecasts = async () => [];
        expect((await getEvCalendarForecastForSite('site-1', options))?.calendarAdvice)
            .toBe('Check event locations and ignored places.');

        options.forceSync = true;
        syncCalendars.mockResolvedValueOnce({ status: 'ok', subscriptions: [{ subscriptionId: 'sub-1', stats: { instances: 0, excluded: {} } }] });
        expect(await getEvCalendarForecastForSite('site-1', options)).not.toHaveProperty('calendarAdvice');
        syncCalendars.mockResolvedValueOnce({ status: 'paused', subscriptions: [] });
        expect((await getEvCalendarForecastForSite('site-1', options))?.calendarAdvice).toBe('Calendar sync is paused.');
    });

    it('explains an empty calendar instead of reporting only success', async () => {
        const { options } = scenario();
        options.deps!.calendarRepo!.listTripForecasts = async () => [];
        const forecast = await getEvCalendarForecastForSite('site-1', options);
        expect(forecast?.calendarSummary).toContain('Check event locations');
    });

    it('suggests checking car tags when no drive matched a car on a regular calendar', async () => {
        const { options, syncCalendars } = scenario();
        options.forceSync = true;
        options.deps!.calendarRepo!.listTripForecasts = async () => [];
        syncCalendars.mockResolvedValueOnce({
            status: 'ok', subscriptions: [{ subscriptionId: 'sub-1', stats: { instances: 1, excluded: { no_vehicle: 1 } } }],
        });
        const forecast = await getEvCalendarForecastForSite('site-1', options);
        expect(forecast?.calendarSummary).toContain('matching car tag');
        expect(forecast?.calendarSummary).not.toContain('ignored places');
    });

    it('ignores troubleshooting details for feeds no longer visible after sync', async () => {
        const { options, syncCalendars } = scenario();
        const [mine] = (await options.deps!.calendarRepo!.forecastSubscriptions('site-1')).visible;
        options.deps!.calendarRepo!.forecastSubscriptions = vi.fn()
            .mockResolvedValueOnce({ hasCalendars: true, visible: [mine, { ...mine, id: 'removed' }] })
            .mockResolvedValueOnce({ hasCalendars: true, visible: [mine] });
        options.forceSync = true;
        options.deps!.calendarRepo!.listTripForecasts = async () => [];
        syncCalendars.mockResolvedValueOnce({
            status: 'ok',
            subscriptions: [
                { subscriptionId: 'removed', stats: { instances: 1, excluded: { no_vehicle: 1 } } },
                { subscriptionId: 'sub-1', stats: { instances: 0, excluded: {} } },
            ],
        });
        const forecast = await getEvCalendarForecastForSite('site-1', options);
        expect(forecast?.calendarSummary).toContain('No events found');
        expect(forecast).not.toHaveProperty('calendarAdvice');
    });

    it('respects tagged-only calendars and ignores excluded or finished drives', async () => {
        const { options, jobs } = scenario();
        jobs.push({ ...jobs[0], id: 'car-2' });
        const repo = options.deps!.calendarRepo!;
        const [sub] = (await repo.forecastSubscriptions('site-1')).visible;
        const [trip] = await repo.listTripForecasts('site-1');
        repo.forecastSubscriptions = async () => ({ hasCalendars: true, visible: [{ ...sub, taggedOnly: true }] });
        repo.listTripForecasts = async () => [{ ...trip, endAt: '2026-12-01T00:00:00Z' }];
        const empty = await getEvCalendarForecastForSite('site-1', options);
        expect(empty?.calendarSummary).toContain('matching car tag');
        repo.listTripForecasts = async () => [{ ...trip, excluded: true }];
        const excluded = await getEvCalendarForecastForSite('site-1', options);
        expect(excluded?.calendarSummary).toContain('All trips were excluded');
    });

    it('does not claim success from cached trips during pauses or failures', async () => {
        const { options, syncCalendars, pruneFinishedTrips } = scenario();
        options.forceSync = true;
        syncCalendars.mockResolvedValueOnce({ status: 'paused', subscriptions: [] });
        expect((await getEvCalendarForecastForSite('site-1', options))?.calendarSummary).toContain('paused');
        syncCalendars.mockRejectedValueOnce(new Error('offline'));
        expect((await getEvCalendarForecastForSite('site-1', options))?.calendarSummary).toContain('Could not sync');
        expect(pruneFinishedTrips).toHaveBeenCalledTimes(2);
    });
});

it('reads a baseline without seeding, syncing or pruning and reproduces the household plan on every pass', async () => {
    const { loadTimelineInputs, planHousehold } = await import('../planning/timeline-inputs');
    const { EvCalendarRepo } = await import('./ev-calendar-repo');
    const { VehicleSocRepo } = await import('./vehicle-soc-repo');
    const { SiteRepo } = await import('@/lib/site-repo');
    const { SmartShiftJobsRepo } = await import('@/features/load-planning/server/jobs-repo');
    const { jobs, options, now, syncCalendars, pruneFinishedTrips } = scenario();
    const deps = options.deps!;
    jobs.push({ ...jobs[0], id: 'car-2' });
    deps.getForecast = async () => ({
        status: 'ready', fetchedAtSec: +now / 1000, intervals: [],
        attribution: { label: 'Forecast by Open-Meteo.', url: 'https://open-meteo.com/' },
        temperatureC: { [Date.parse('2026-12-08T17:00Z') / 1000]: -10 },
    });
    const [trip] = await deps.calendarRepo!.listTripForecasts('site-1');
    deps.calendarRepo!.listTripForecasts = async () => [trip, { ...trip, id: 2, vehicleJobId: 'car-2' }];
    const legacy = await getEvCalendarForecastForSite('site-1', { ...options, syncIfStale: false });
    expect(legacy?.vehicles).toHaveLength(2);
    pruneFinishedTrips.mockClear();
    try {
        vi.spyOn(SiteRepo.prototype, 'getSite').mockImplementation(deps.siteRepo!.getSite);
        vi.spyOn(SmartShiftJobsRepo.prototype, 'list').mockResolvedValue(jobs);
        const seed = vi.spyOn(SmartShiftJobsRepo.prototype, 'listOrSeed').mockRejectedValue(new Error('unexpected seed'));
        vi.spyOn(EvCalendarRepo.prototype, 'listSubscriptions').mockImplementation(async id => (await deps.calendarRepo!.forecastSubscriptions(id)).visible);
        vi.spyOn(EvCalendarRepo.prototype, 'listTripForecasts').mockImplementation(deps.calendarRepo!.listTripForecasts);
        vi.spyOn(EvCalendarRepo.prototype, 'getSiteContext').mockResolvedValue({ timeZone: 'UTC', home: null, memberEmails: [] });
        const pending = vi.spyOn(EvCalendarRepo.prototype, 'hasPendingDriving').mockResolvedValue(false);
        vi.spyOn(EvCalendarRepo.prototype, 'vehicleUnavailability').mockResolvedValue(new Map());
        vi.spyOn(EvCalendarRepo.prototype, 'pruneFinishedTrips').mockImplementation(pruneFinishedTrips);
        vi.spyOn(VehicleSocRepo.prototype, 'latestBySite').mockImplementation(async id => (await deps.socRepo!.forecastChargeState(id, false)).snapshotsByJob);
        vi.spyOn(VehicleSocRepo.prototype, 'latestConfirmedAnchorsBySite').mockResolvedValue(new Map());
        vi.spyOn(await import('@/features/billing/server/current-billing-service'), 'readCurrentBilling').mockImplementation(deps.readBilling!);
        vi.spyOn(await import('@/features/load-planning/server/household-pattern-service'), 'loadHouseholdPatternForSite').mockImplementation(deps.loadPattern!);
        const solar = vi.spyOn(await import('@/features/solar/server/solar-forecast-service'), 'getSolarForecastForSite').mockImplementation(deps.getForecast!);
        const baseline = await loadTimelineInputs('site-1', 'member', 'car-1', now);
        if (typeof baseline === 'string') throw new Error(baseline);
        const before = structuredClone(baseline.inputs);
        const { buildTimeline } = await import('../planning/timeline-service');
        const result = buildTimeline(baseline, 'site-1', 'member', 'car-1');
        expect(result?.points.length).toBeGreaterThan(0);
        expect(result?.sessions.map(s => s.charge)).toEqual(
            [legacy!.vehicles[0].charge1, legacy!.vehicles[0].charge2, ...legacy!.vehicles[0].additionalCharges ?? []].filter(Boolean),
        );
        expect(planHousehold(baseline.inputs)).toEqual(legacy?.vehicles);
        expect(planHousehold(baseline.inputs)).toEqual(legacy?.vehicles);
        expect(baseline.inputs).toEqual(before);
        expect(solar).toHaveBeenCalledWith(expect.anything(), { now, readOnly: true });
        expect(seed).not.toHaveBeenCalled();
        expect(syncCalendars).not.toHaveBeenCalled();
        expect(pruneFinishedTrips).not.toHaveBeenCalled();
        expect(await loadTimelineInputs('site-1', 'member', 'foreign', now)).toBe('missing');
        pending.mockResolvedValue(true);
        expect(await loadTimelineInputs('site-1', 'member', 'car-1', now)).toBe('unavailable');
    } finally {
        vi.restoreAllMocks();
    }
});

it('uses baseline demand on failed, stale, future or legacy weather reads', async () => {
    const { options, now } = scenario();
    const read = () => getEvCalendarForecastForSite('site-1', { ...options, syncIfStale: false });
    const baseline = await read();
    options.deps!.getForecast = async () => { throw new Error('Weather unavailable'); };
    expect(await read()).toEqual(baseline);
    const weather = {
        status: 'ready' as const, intervals: [], fetchedAtSec: +now / 1000,
        attribution: { label: 'Forecast by Open-Meteo.', url: 'https://open-meteo.com/' },
    };
    options.deps!.getForecast = async () => weather;
    expect(await read()).toEqual(baseline);
    for (const age of [-1, 21601, 0]) {
        options.deps!.getForecast = async () => ({
            ...weather, fetchedAtSec: weather.fetchedAtSec - age,
            temperatureC: { [Date.parse('2026-12-08T17:00Z') / 1000]: -10 },
        });
        const plan = await read();
        if (age) expect(plan).toEqual(baseline);
        else {
            expect(plan?.vehicles[0].total10DayWallKwh).toBeGreaterThan(baseline!.vehicles[0].total10DayWallKwh);
            expect(plan?.vehicles[0].availabilityRevision).not.toBe(baseline?.vehicles[0].availabilityRevision);
        }
    }
});
