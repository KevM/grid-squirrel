import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
    verifySiteAccessMock,
    getCurrentUserMock,
    isCrossOriginMock,
    createSubscriptionMock,
    listSubscriptionsMock,
    updateSubscriptionMock,
    deleteSubscriptionMock,
    hasSubscriptionsMock,
    listIgnoredLocationsMock,
    listTripForecastsMock,
    getSiteContextMock,
    updateTripMock,
    ignoreTripLocationMock,
    removeIgnoredLocationMock,
    pruneFinishedTripsMock,
    syncSiteCalendarsMock,
    getTransientMapStopsMock,
    getForecastMock,
    socRecordMock,
    socDismissMock,
    socSupersedeDriftMock,
    jobsUpdateMock,
    jobsListOrSeedMock,
} = vi.hoisted(() => ({
    verifySiteAccessMock: vi.fn(),
    getCurrentUserMock: vi.fn(),
    isCrossOriginMock: vi.fn(),
    createSubscriptionMock: vi.fn(),
    listSubscriptionsMock: vi.fn(),
    updateSubscriptionMock: vi.fn(),
    deleteSubscriptionMock: vi.fn(),
    hasSubscriptionsMock: vi.fn(),
    listIgnoredLocationsMock: vi.fn(),
    listTripForecastsMock: vi.fn(),
    getSiteContextMock: vi.fn(),
    updateTripMock: vi.fn(),
    ignoreTripLocationMock: vi.fn(),
    removeIgnoredLocationMock: vi.fn(),
    pruneFinishedTripsMock: vi.fn(),
    syncSiteCalendarsMock: vi.fn(),
    getTransientMapStopsMock: vi.fn(),
    getForecastMock: vi.fn(),
    socRecordMock: vi.fn(),
    socDismissMock: vi.fn(),
    socSupersedeDriftMock: vi.fn(),
    jobsUpdateMock: vi.fn(),
    jobsListOrSeedMock: vi.fn(),
}));

vi.mock('@/lib/shared-home', () => ({ sharedHome: async () => ({ members: [], trips: [], integrations: [] }) }));
vi.mock('@/lib/auth-checks', () => ({
    getAuthorizedSiteIds: async () => await verifySiteAccessMock() ? ['s1'] : [],
    verifySiteAccess: verifySiteAccessMock,
    getCurrentUser: getCurrentUserMock,
}));
vi.mock('@/lib/request-security', () => ({ isCrossOriginRequest: isCrossOriginMock }));
vi.mock('@/features/ev-calendar/server/ev-calendar-repo', async () => {
    const actual = await vi.importActual<typeof import('@/features/ev-calendar/server/ev-calendar-repo')>('@/features/ev-calendar/server/ev-calendar-repo');
    return {
        ...actual,
        EvCalendarRepo: class {
            createSubscription = createSubscriptionMock;
            listSubscriptions = listSubscriptionsMock;
            updateSubscription = updateSubscriptionMock;
            deleteSubscription = deleteSubscriptionMock;
            pruneFinishedTrips = pruneFinishedTripsMock;
            hasSubscriptions = hasSubscriptionsMock;
            listIgnoredLocations = listIgnoredLocationsMock;
            listTripForecasts = listTripForecastsMock;
            getSiteContext = getSiteContextMock;
            updateTrip = updateTripMock;
            ignoreTripLocation = ignoreTripLocationMock;
            removeIgnoredLocation = removeIgnoredLocationMock;
        },
    };
});
vi.mock('@/features/ev-calendar/server/transient-map-stops', () => ({
    getTransientMapStops: getTransientMapStopsMock,
}));
vi.mock('@/features/ev-calendar/server/calendar-sync-service', async () => {
    const actual = await vi.importActual<typeof import('@/features/ev-calendar/server/calendar-sync-service')>('@/features/ev-calendar/server/calendar-sync-service');
    return {
        ...actual,
        syncSiteCalendars: syncSiteCalendarsMock,
    };
});
vi.mock('@/features/ev-calendar/server/ev-calendar-forecast-service', () => ({
    getEvCalendarForecastForSite: getForecastMock,
}));
vi.mock('@/features/ev-calendar/server/vehicle-soc-repo', async () => {
    const actual = await vi.importActual<typeof import('@/features/ev-calendar/server/vehicle-soc-repo')>('@/features/ev-calendar/server/vehicle-soc-repo');
    return {
        ...actual,
        VehicleSocRepo: class {
            recordManualCharge = socRecordMock;
            dismissDetectedCharge = socDismissMock;
            confirmDetectedChargeAtomically = async (
                siteId: string,
                vehicleJobId: string,
                input: {
                    requestedChargeEndedAt: Date | null;
                    recordedAt: Date;
                    resolveProposal: () => Promise<{ socPct: number; chargeEndedAt: Date } | null>;
                },
            ) => {
                const proposal = await input.resolveProposal();
                if (!proposal) return { claimed: false, snapshot: null, socPct: null };
                const snapshot = await socRecordMock(siteId, vehicleJobId, {
                    socPct: proposal.socPct,
                    source: 'detected_charge',
                    confidence: 'anchored',
                    recordedAt: input.recordedAt,
                });
                if (!snapshot) return { claimed: false, snapshot: null, socPct: null, notFound: true };
                await socSupersedeDriftMock(siteId, vehicleJobId, proposal.chargeEndedAt);
                await socDismissMock(siteId, proposal.chargeEndedAt);
                return { claimed: true, snapshot, socPct: proposal.socPct };
            };
        },
    };
});
vi.mock('@/features/load-planning/server/jobs-repo', async () => {
    const actual = await vi.importActual<typeof import('@/features/load-planning/server/jobs-repo')>('@/features/load-planning/server/jobs-repo');
    return {
        ...actual,
        SmartShiftJobsRepo: class {
            update = jobsUpdateMock;
            listOrSeed = jobsListOrSeedMock;
        },
    };
});

import { GET as GET_SUBS, POST as POST_SUBS } from './subscriptions/route';
import { DELETE as DELETE_SUB, PATCH as PATCH_SUB } from './subscriptions/[subscriptionId]/route';
import { GET as GET_FORECAST } from './forecast/route';
import { GET as GET_TRIPS } from './trips/route';
import { PATCH as PATCH_TRIP } from './trips/[tripId]/route';
import { POST as POST_IGNORED } from './ignored-locations/route';
import { DELETE as DELETE_IGNORED } from './ignored-locations/[ignoredId]/route';
import { POST as POST_SOC } from './soc/route';
import { GET as GET_MAP_STOPS } from './map-stops/route';

describe('ev-calendar site API routes', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        verifySiteAccessMock.mockResolvedValue(true);
        getCurrentUserMock.mockResolvedValue({ id: 'u1' });
        isCrossOriginMock.mockReturnValue(false);
        getSiteContextMock.mockResolvedValue({ timeZone: 'America/Los_Angeles', home: { latitude: 37.77, longitude: -122.41 }, memberEmails: [] });
        listSubscriptionsMock.mockResolvedValue([{
            id: 'sub1', siteId: 's1', label: 'Family', urlHost: 'calendar.example.com',
            taggedOnly: false, maxRoundTripMiles: 300, lastFetchedAt: null, lastParsedAt: null, lastStatus: null,
            createdAt: '2026-12-07T00:00:00Z', updatedAt: '2026-12-07T00:00:00Z',
        }]);
        listIgnoredLocationsMock.mockResolvedValue([]);
        listTripForecastsMock.mockResolvedValue([]);
        hasSubscriptionsMock.mockResolvedValue(true);
        syncSiteCalendarsMock.mockResolvedValue({ status: 'ok', subscriptions: [] });
        getForecastMock.mockResolvedValue({ siteId: 's1', hasCalendars: true, vehicles: [], billSummary: { hasPlannedCharges: false } });
    });

    it('finishes syncing a wider distance limit before returning the refreshed subscription', async () => {
        const updated = { id: 'sub1', siteId: 's1', maxRoundTripMiles: 350 };
        updateSubscriptionMock.mockResolvedValueOnce(updated);
        let synced = false;
        syncSiteCalendarsMock.mockImplementationOnce(async () => {
            await Promise.resolve();
            synced = true;
            return { status: 'ok', subscriptions: [] };
        });
        listSubscriptionsMock.mockImplementationOnce(async () => [
            { ...updated, lastStatus: synced ? 'ok' : 'pending' },
        ]);

        const response = await PATCH_SUB(new NextRequest('https://example.test/api/site/s1/ev-calendar/subscriptions/sub1', {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ maxRoundTripMiles: 350 }),
        }), { params: Promise.resolve({ id: 's1', subscriptionId: 'sub1' }) });

        expect(response.status).toBe(200);
        expect(updateSubscriptionMock.mock.calls[0]?.[2]?.maxRoundTripMiles).toBe(350);
        expect(syncSiteCalendarsMock).toHaveBeenCalledTimes(1);
        expect(syncSiteCalendarsMock.mock.calls[0]?.[2]?.force).toBe(true);
        expect(updateSubscriptionMock.mock.invocationCallOrder[0]).toBeLessThan(syncSiteCalendarsMock.mock.invocationCallOrder[0]);
        const result = await response.json();
        expect(result.subscription.lastStatus).toBe('ok');
    });

    it('enforces auth and cross-origin protections', async () => {
        verifySiteAccessMock.mockResolvedValue(false);
        const unauth = await GET_SUBS(new NextRequest('https://example.test/api/site/s1/ev-calendar/subscriptions'), {
            params: Promise.resolve({ id: 's1' }),
        });
        expect(unauth.status).toBe(401);

        verifySiteAccessMock.mockResolvedValue(true);
        isCrossOriginMock.mockReturnValue(true);
        const csrf = await POST_SUBS(new NextRequest('https://example.test/api/site/s1/ev-calendar/subscriptions', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ url: 'https://calendar.example.com/a.ics', label: 'Family' }),
        }), { params: Promise.resolve({ id: 's1' }) });
        expect(csrf.status).toBe(403);
    });

    it('rejects non-JSON writes before reading a session and keeps errors private', async () => {
        const response = await POST_SUBS(new NextRequest('https://example.test/api/site/s1/ev-calendar/subscriptions', {
            method: 'POST', body: '{}', headers: { 'content-type': 'text/plain' },
        }), { params: Promise.resolve({ id: 's1' }) });
        expect(response.status).toBe(415);
        expect(response.headers.get('cache-control')).toBe('private, no-store, max-age=0');
        expect(getCurrentUserMock).not.toHaveBeenCalled();
        expect(createSubscriptionMock).not.toHaveBeenCalled();
    });

    it('creates, updates, and deletes subscriptions returning masked host only', async () => {
        createSubscriptionMock.mockResolvedValue({
            id: 'sub1', siteId: 's1', label: 'Family', urlHost: 'calendar.example.com',
            taggedOnly: false, maxRoundTripMiles: 300, lastFetchedAt: null, lastParsedAt: null, lastStatus: null,
            createdAt: '2026-12-07T00:00:00Z', updatedAt: '2026-12-07T00:00:00Z',
        });

        const postRes = await POST_SUBS(new NextRequest('https://example.test/api/site/s1/ev-calendar/subscriptions', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ url: 'https://calendar.example.com/secret-token.ics', label: 'Family' }),
        }), { params: Promise.resolve({ id: 's1' }) });
        expect(postRes.status).toBe(201);
        const postBody = await postRes.json();
        expect(postBody.subscription.urlHost).toBe('calendar.example.com');
        expect(JSON.stringify(postBody)).not.toContain('secret-token');
        expect(syncSiteCalendarsMock).toHaveBeenCalledWith('s1', expect.objectContaining({ repo: expect.anything() }), { force: true });

        updateSubscriptionMock.mockResolvedValue({
            id: 'sub1', siteId: 's1', label: 'Work', urlHost: 'calendar.example.com',
            taggedOnly: true, maxRoundTripMiles: 200, lastFetchedAt: null, lastParsedAt: null, lastStatus: null,
            createdAt: '2026-12-07T00:00:00Z', updatedAt: '2026-12-07T00:00:00Z',
        });
        const invalid = await PATCH_SUB(new NextRequest('https://example.test/api/site/s1/ev-calendar/subscriptions/sub1', {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ color: 'blue' }),
        }), { params: Promise.resolve({ id: 's1', subscriptionId: 'sub1' }) });
        expect(invalid.status).toBe(400);
        const patchRes = await PATCH_SUB(new NextRequest('https://example.test/api/site/s1/ev-calendar/subscriptions/sub1', {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ label: 'Work', color: 'pink', taggedOnly: true, maxRoundTripMiles: 200 }),
        }), { params: Promise.resolve({ id: 's1', subscriptionId: 'sub1' }) });
        expect(patchRes.status).toBe(200);
        expect(updateSubscriptionMock).toHaveBeenCalledWith('s1', 'sub1', expect.objectContaining({ color: 'pink' }));

        jobsListOrSeedMock.mockResolvedValue([{
            id: 'car1',
            kind: 'car',
            carSettings: { capacityKwh: 60, initialStateOfCharge: 50, targetStateOfCharge: 80, chargingLevel: 'level2' },
        }]);
        deleteSubscriptionMock.mockResolvedValue(true);
        const delRes = await DELETE_SUB(new NextRequest('https://example.test/api/site/s1/ev-calendar/subscriptions/sub1', {
            method: 'DELETE',
        }), { params: Promise.resolve({ id: 's1', subscriptionId: 'sub1' }) });
        expect(delRes.status).toBe(200);
        expect(deleteSubscriptionMock).toHaveBeenCalledWith(
            's1',
            'sub1',
            expect.objectContaining({
                now: expect.any(Date),
                cars: [expect.objectContaining({ jobId: 'car1', capacityKwh: 60 })],
            }),
        );
    });

    it('returns the saved ignore edit and cached forecast if the forced sync fails', async () => {
        ignoreTripLocationMock.mockResolvedValueOnce({ id: 5, label: 'Office' });
        syncSiteCalendarsMock.mockRejectedValueOnce(new Error('offline'));
        const response = await POST_IGNORED(new NextRequest('https://example.test/api/site/s1/ev-calendar/ignored-locations', {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ tripId: 12, label: 'Office' }),
        }), { params: Promise.resolve({ id: 's1' }) });
        expect(response.status).toBe(201);
        expect(await response.json()).toMatchObject({ ignoredLocation: { id: 5 }, trips: [], forecast: { siteId: 's1' } });
        expect(getSiteContextMock).toHaveBeenCalledWith('s1', { includeMemberEmails: false });
        expect(getForecastMock).toHaveBeenCalledWith('s1', expect.objectContaining({ memberId: 'u1', syncIfStale: false }));
    });

    it('saves both trip fields in one edit and reads trips only for the response', async () => {
        updateTripMock.mockResolvedValueOnce(true);
        const response = await PATCH_TRIP(new NextRequest('https://example.test/api/site/s1/ev-calendar/trips/12', {
            method: 'PATCH', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ excluded: false, chainOverride: null }),
        }), { params: Promise.resolve({ id: 's1', tripId: '12' }) });
        expect(response.status).toBe(200);
        expect(updateTripMock).toHaveBeenCalledExactlyOnceWith('s1', 12, { excluded: false, chainOverride: null });
        expect(syncSiteCalendarsMock).toHaveBeenCalledTimes(1);
        expect(listTripForecastsMock).toHaveBeenCalledTimes(1);
    });

    it('handles trip exclusion, ignored locations, map stops, forecast, and SoC confirmation', async () => {
        const forecastRes = await GET_FORECAST(new NextRequest('https://example.test/api/site/s1/ev-calendar/forecast'), {
            params: Promise.resolve({ id: 's1' }),
        });
        expect(forecastRes.status).toBe(200);

        const tripsRes = await GET_TRIPS(new NextRequest('https://example.test/api/site/s1/ev-calendar/trips'), {
            params: Promise.resolve({ id: 's1' }),
        });
        expect(tripsRes.status).toBe(200);

        updateTripMock.mockResolvedValue(true);
        const patchTrip = await PATCH_TRIP(new NextRequest('https://example.test/api/site/s1/ev-calendar/trips/12', {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ excluded: true }),
        }), { params: Promise.resolve({ id: 's1', tripId: '12' }) });
        expect(patchTrip.status).toBe(200);
        expect(updateTripMock).toHaveBeenCalledWith('s1', 12, { excluded: true });

        ignoreTripLocationMock.mockResolvedValue({ id: 5, label: 'Office', createdAt: '2026-12-07T00:00:00Z' });
        const ignoreRes = await POST_IGNORED(new NextRequest('https://example.test/api/site/s1/ev-calendar/ignored-locations', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ tripId: 12, label: 'Office' }),
        }), { params: Promise.resolve({ id: 's1' }) });
        expect(ignoreRes.status).toBe(201);

        removeIgnoredLocationMock.mockResolvedValue(true);
        const unignoreRes = await DELETE_IGNORED(new NextRequest('https://example.test/api/site/s1/ev-calendar/ignored-locations/5', {
            method: 'DELETE',
        }), { params: Promise.resolve({ id: 's1', ignoredId: '5' }) });
        expect(unignoreRes.status).toBe(200);

        socRecordMock.mockResolvedValue({
            id: 1, vehicleJobId: 'car1', socPct: 80, source: 'detected_charge', confidence: 'anchored', recordedAt: '2026-12-07T10:00:00Z',
        });
        jobsUpdateMock.mockResolvedValue({ id: 'car1' });
        jobsListOrSeedMock.mockResolvedValue([{
            id: 'car1',
            kind: 'car',
            carSettings: { capacityKwh: 60, initialStateOfCharge: 50, targetStateOfCharge: 80, chargingLevel: 'level2' },
        }]);
        getForecastMock.mockResolvedValueOnce({
            siteId: 's1',
            hasCalendars: true,
            detectedCharge: {
                vehicleJobId: 'car1',
                vehicleName: 'Car 1',
                addedWallKwh: 20,
                estimatedSocPct: 80,
                chargeEndedAt: '2026-12-07T10:00:00Z',
                candidates: [{ vehicleJobId: 'car1', vehicleName: 'Car 1', estimatedSocPct: 80 }],
            },
        });
        const socRes = await POST_SOC(new NextRequest('https://example.test/api/site/s1/ev-calendar/soc', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'confirm_charge', vehicleJobId: 'car1', socPct: 80, chargeEndedAt: '2026-12-07T10:00:00Z' }),
        }), { params: Promise.resolve({ id: 's1' }) });
        expect(socRes.status).toBe(200);
        expect(pruneFinishedTripsMock).toHaveBeenCalledTimes(1);
        expect(socRecordMock).toHaveBeenCalledWith('s1', 'car1', expect.objectContaining({
            socPct: 80, source: 'detected_charge', confidence: 'anchored',
        }));
        expect(socSupersedeDriftMock).toHaveBeenCalledWith('s1', 'car1', new Date('2026-12-07T10:00:00Z'));
        expect(socDismissMock).toHaveBeenCalledWith('s1', new Date('2026-12-07T10:00:00Z'));

        const dismissRes = await POST_SOC(new NextRequest('https://example.test/api/site/s1/ev-calendar/soc', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'dismiss_charge', chargeEndedAt: '2026-12-07T10:00:00Z' }),
        }), { params: Promise.resolve({ id: 's1' }) });
        expect(dismissRes.status).toBe(200);
        expect(socDismissMock).toHaveBeenCalledTimes(2);

        getTransientMapStopsMock.mockResolvedValue({ home: { latitude: 37.77, longitude: -122.41 }, stops: [] });
        const stopsRes = await GET_MAP_STOPS(new NextRequest('https://example.test/api/site/s1/ev-calendar/map-stops?date=2026-12-08'), {
            params: Promise.resolve({ id: 's1' }),
        });
        expect(stopsRes.status).toBe(200);
        expect(getTransientMapStopsMock).toHaveBeenCalledWith('s1', '2026-12-08', expect.objectContaining({ repo: expect.anything() }));
    });

    it('records manual charge through the same anchor operation as a job edit', async () => {
        socRecordMock.mockResolvedValue({ vehicleJobId: 'car1', socPct: 65 });
        jobsListOrSeedMock.mockResolvedValue([]);
        getForecastMock.mockResolvedValue(null);
        const response = await POST_SOC(new NextRequest('https://example.test/api/site/s1/ev-calendar/soc', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'manual', vehicleJobId: 'car1', socPct: 65 }),
        }), { params: Promise.resolve({ id: 's1' }) });
        expect(response.status).toBe(200);
        expect(socRecordMock).toHaveBeenCalledWith('s1', 'car1', 65, expect.any(Date));
        expect(socDismissMock).not.toHaveBeenCalled();
    });

    it('revalidates detected-charge confirmations server-side so stale client estimates cannot overwrite driving', async () => {
        jobsListOrSeedMock.mockResolvedValue([{
            id: 'car1',
            kind: 'car',
            carSettings: { capacityKwh: 60, initialStateOfCharge: 50, targetStateOfCharge: 80, chargingLevel: 'level2' },
        }]);
        jobsUpdateMock.mockResolvedValue({ id: 'car1' });
        socRecordMock.mockResolvedValue({
            id: 2, vehicleJobId: 'car1', socPct: 35, source: 'detected_charge', confidence: 'anchored', recordedAt: '2026-12-07T18:00:00Z',
        });
        // Client submits stale 65% from before a trip finished; server recomputes 35% after pruning.
        getForecastMock.mockResolvedValueOnce({
            siteId: 's1',
            hasCalendars: true,
            detectedCharge: {
                vehicleJobId: 'car1',
                vehicleName: 'Car 1',
                addedWallKwh: 10,
                estimatedSocPct: 35,
                chargeEndedAt: '2026-12-07T10:00:00Z',
                candidates: [{ vehicleJobId: 'car1', vehicleName: 'Car 1', estimatedSocPct: 35 }],
            },
        });
        const res = await POST_SOC(new NextRequest('https://example.test/api/site/s1/ev-calendar/soc', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'confirm_charge', vehicleJobId: 'car1', socPct: 65, chargeEndedAt: '2026-12-07T10:00:00Z' }),
        }), { params: Promise.resolve({ id: 's1' }) });
        expect(res.status).toBe(200);
        expect(socRecordMock).toHaveBeenCalledWith('s1', 'car1', expect.objectContaining({ socPct: 35 }));
        expect(jobsUpdateMock).toHaveBeenCalledWith('s1', 'car1', { quickEditCarCharge: { current: 35 } });

        // If the prompt is already gone (stale tab), no snapshot is written.
        socRecordMock.mockClear();
        getForecastMock.mockResolvedValueOnce({ siteId: 's1', hasCalendars: true, detectedCharge: null });
        const staleRes = await POST_SOC(new NextRequest('https://example.test/api/site/s1/ev-calendar/soc', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'confirm_charge', vehicleJobId: 'car1', socPct: 65, chargeEndedAt: '2026-12-07T10:00:00Z' }),
        }), { params: Promise.resolve({ id: 's1' }) });
        expect(staleRes.status).toBe(200);
        expect(socRecordMock).not.toHaveBeenCalled();
    });

    it('skips full calendar resync when excluding a standalone trip, but resyncs for chained trips', async () => {
        const standaloneTrip = {
            id: 42,
            subscriptionId: 'sub1',
            vehicleJobId: 'car1',
            eventUidHash: 'hash-42',
            date: '2026-12-10',
            startAt: '2026-12-10T15:00:00Z',
            endAt: '2026-12-10T16:00:00Z',
            departAt: '2026-12-10T14:30:00Z',
            returnAt: '2026-12-10T16:30:00Z',
            displayTitle: 'Dinner',
            distanceMiles: 24,
            estimatedWallKwh: 8,
            returnWallKwh: 4,
            chainedFromPrevious: false,
            chainOverride: null,
            excluded: false,
            skipReason: null,
        };
        listTripForecastsMock.mockResolvedValue([standaloneTrip]);
        updateTripMock.mockResolvedValue(true);
        getSiteContextMock.mockResolvedValue({ timeZone: 'America/Chicago', home: null, memberEmails: [] });
        getForecastMock.mockResolvedValue({ siteId: 's1', hasCalendars: true });

        const fastRes = await PATCH_TRIP(new NextRequest('https://example.test/api/site/s1/ev-calendar/trips/42', {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ excluded: true }),
        }), { params: Promise.resolve({ id: 's1', tripId: '42' }) });
        expect(fastRes.status).toBe(200);
        expect(syncSiteCalendarsMock).not.toHaveBeenCalled();

        listTripForecastsMock.mockResolvedValue([{ ...standaloneTrip, excluded: true }]);
        const restored = await PATCH_TRIP(new NextRequest('https://example.test/api/site/s1/ev-calendar/trips/42', {
            method: 'PATCH', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ excluded: false }),
        }), { params: Promise.resolve({ id: 's1', tripId: '42' }) });
        expect(restored.status).toBe(200);
        expect(syncSiteCalendarsMock).toHaveBeenCalledTimes(1);
        syncSiteCalendarsMock.mockClear();

        listTripForecastsMock.mockResolvedValue([{ ...standaloneTrip, chainedFromPrevious: true }]);
        const chainedRes = await PATCH_TRIP(new NextRequest('https://example.test/api/site/s1/ev-calendar/trips/42', {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ excluded: true }),
        }), { params: Promise.resolve({ id: 's1', tripId: '42' }) });
        expect(chainedRes.status).toBe(200);
        expect(syncSiteCalendarsMock).toHaveBeenCalledWith('s1', expect.objectContaining({ repo: expect.anything() }), { force: true });
    });
});

const outcomeLog = vi.hoisted(() => vi.fn());
vi.mock('@/lib/observability', async importOriginal => ({
    ...await importOriginal<typeof import('@/lib/observability')>(),
    logEvent: outcomeLog,
}));
const timeline = vi.hoisted(() => vi.fn());
vi.mock('@/features/ev-calendar/planning/timeline-service', () => ({ getTimeline: timeline }));
import { POST as postTimeline } from './timeline/route';

describe('read-only timeline', () => {
    const request = (data: unknown = { vehicleJobId: 'car', edits: [] }) => postTimeline(new NextRequest(
        'https://example.test/api/site/s1/ev-calendar/timeline',
        { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) },
    ), { params: Promise.resolve({ id: 's1' }) });

    beforeEach(() => {
        vi.clearAllMocks();
        getCurrentUserMock.mockResolvedValue({ id: 'u1' });
        isCrossOriginMock.mockReturnValue(false);
        verifySiteAccessMock.mockResolvedValue(true);
        timeline.mockReset();
        vi.stubEnv('EV_TIMELINE_ENABLED', '1');
        return () => vi.unstubAllEnvs();
    });

    it('emits one allowlisted terminal outcome even on stale inputs, sensitive errors and serialization failure', async () => {
        const { Conflict } = await import('@/features/ev-calendar/planning/timeline-alternatives');
        const canary = 'Private visit, 123 Main St, 43.751,-87.713';
        const baseline = { vehicleJobId: 'private-car', edits: [] };
        const preview = { ...baseline, token: '123.' + 'b'.repeat(64), revision: 'a'.repeat(64), sessionKey: 'charge-0' };
        const wire = { points: [{ title: canary, tripId: 1234 }] };
        const check = async (body: unknown, status: number, outcome: string, fields: Record<string, unknown>) => {
            outcomeLog.mockClear();
            const response = await request(body);
            expect(response.status).toBe(status);
            expect(outcomeLog.mock.calls).toEqual([[status === 500 ? 'error' : 'info', 'ev.timeline.' + outcome, {
                mode: body === preview ? 'preview' : 'baseline', version: 1, durationMs: expect.any(Number), ...fields,
            }]]);
            if (status >= 400) expect(await response.text()).not.toContain(canary);
        };
        timeline.mockResolvedValueOnce(wire).mockResolvedValueOnce({ timeline: wire, options: [canary] })
            .mockRejectedValueOnce(new Conflict('charge-0')).mockRejectedValueOnce(new Conflict(canary))
            .mockRejectedValueOnce(new Error(canary)).mockResolvedValueOnce({ ...wire, toJSON() { throw new Error(canary); } })
            .mockResolvedValueOnce('unavailable');
        await check(baseline, 200, 'completed', { pointCount: 1 });
        await check(preview, 200, 'completed', { pointCount: 1, optionCount: 1 });
        const stale = { reason: 'stale' };
        await check(preview, 409, 'rejected', stale);
        await check(preview, 409, 'rejected', stale);
        await check(preview, 500, 'failed', { reason: 'projection_failed' });
        await check(baseline, 500, 'failed', { reason: 'projection_failed' });
        await check(baseline, 503, 'unavailable', { reason: 'inputs_unavailable' });
        await check({ ...baseline, address: canary }, 400, 'rejected', { reason: 'invalid_request' });
        verifySiteAccessMock.mockResolvedValue(false);
        await check(baseline, 401, 'rejected', { reason: 'unauthorized' });
        vi.stubEnv('EV_TIMELINE_ENABLED', '0');
        await check(baseline, 404, 'unavailable', { reason: 'disabled' });
    });

    it('scopes the v1 response to the member, without write-through or cache access', async () => {
        const { readFile } = await import('node:fs/promises');
        const wire = JSON.parse(await readFile('../ios-app/Packages/PWUsageCore/Tests/PWUsageCoreTests/Fixtures/ev-timeline.json', 'utf8'));
        timeline.mockResolvedValueOnce(wire);
        const response = await request();
        expect(response.status).toBe(200);
        expect(response.headers.get('cache-control')).toContain('private, no-store');
        expect(await response.json()).toEqual(wire);
        expect(timeline).toHaveBeenCalledWith('s1', 'u1', 'car');
        expect(getForecastMock).not.toHaveBeenCalled();
    });

    it('bounds previews, checks member scope and reports stale constraints', async () => {
        const { Conflict } = await import('@/features/ev-calendar/planning/timeline-alternatives');
        const body = { vehicleJobId: 'car', token: '123.' + 'b'.repeat(64), revision: 'a'.repeat(64),
            sessionKey: 'charge-0', edits: [{ kind: 'skip', sessionKey: 'charge-1' }] };
        expect((await request({ ...body, edits: [...body.edits, ...body.edits] })).status).toBe(400);
        expect((await request({ ...body, token: 'x'.repeat(4100) })).status).toBe(413);
        expect(timeline).not.toHaveBeenCalled();
        timeline.mockResolvedValueOnce({ timeline: { points: [] }, options: [] }).mockRejectedValueOnce(new Conflict('charge-1'));
        expect((await request(body)).status).toBe(200);
        expect(timeline).toHaveBeenCalledWith('s1', 'u1', 'car', body);
        const stale = await request(body);
        expect(stale.status).toBe(409);
        expect(await stale.json()).toEqual({ error: 'stale', sessionKey: 'charge-1' });
        expect(getForecastMock).not.toHaveBeenCalled();
    });

    it('rejects writes, unknown fields, missing access and cross-origin requests before loading', async () => {
        expect((await request({ vehicleJobId: 'car', edits: ['skip'] })).status).toBe(400);
        expect((await request({ vehicleJobId: 'car', edits: [], memberId: 'other' })).status).toBe(400);
        expect((await request(null)).status).toBe(400);
        verifySiteAccessMock.mockResolvedValue(false);
        expect((await request()).status).toBe(401);
        isCrossOriginMock.mockReturnValue(true);
        expect((await request()).status).toBe(403);
        expect(timeline).not.toHaveBeenCalled();
    });

    it('fails closed on unknown cars, unavailable inputs, internal errors and a disabled route', async () => {
        timeline.mockResolvedValueOnce('missing').mockResolvedValueOnce('unavailable').mockRejectedValueOnce(new Error('private'));
        expect((await request()).status).toBe(404);
        expect((await request()).status).toBe(503);
        const failed = await request();
        expect(failed.status).toBe(500);
        expect(await failed.text()).not.toContain('private');
        vi.stubEnv('EV_TIMELINE_ENABLED', '0');
        expect((await request()).status).toBe(404);
        expect(timeline).toHaveBeenCalledTimes(3);
    });
});
