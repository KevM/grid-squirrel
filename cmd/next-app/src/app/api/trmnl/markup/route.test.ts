import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CHARGING_ICON, DISCHARGING_ICON } from '@/features/trmnl/presentation/icons';

const mocks = vi.hoisted(() => {
    return {
        logEvent: vi.fn(),
        countActivity: vi.fn(),
        toDataURL: vi.fn<(payload: string, options?: unknown) => Promise<string>>(async () => 'data:image/png;base64,QR'),
        verifySiteAccess: vi.fn(),
        updateCarouselIndex: vi.fn(),
        findByUuidWithSite: vi.fn(),
        getSite: vi.fn(),
        repairConnection: vi.fn(),
        getLiveRefreshState: vi.fn(),
        getSiteCurrencyCode: vi.fn(),
        getLatestEnergyData: vi.fn(),
        getCycleAggregates: vi.fn(),
        getRawEnergyData: vi.fn(),
        getUsageByTOU: vi.fn(),
        getTariffsForSite: vi.fn(),
        getSchedulesForSite: vi.fn(),
        after: vi.fn(),
        refreshLive: vi.fn(),
        refreshToday: vi.fn(),
        getSolarForecast: vi.fn(),
    };
});

vi.mock('@/features/full-history/server/site-activity', () => ({ countActivityDay: mocks.countActivity }));
vi.mock('@/lib/emergency-controls', () => ({ isPaused: vi.fn(async () => false) }));
vi.mock('next/server', async (importOriginal) => {
    const actual = await importOriginal<typeof import('next/server')>();
    return {
        ...actual,
        after: mocks.after,
    };
});

vi.mock('@/lib/observability', async importOriginal => ({
    ...await importOriginal<typeof import('@/lib/observability')>(),
    logEvent: mocks.logEvent,
}));
vi.mock('qrcode', () => ({ default: { toDataURL: mocks.toDataURL } }));

vi.mock('@/lib/today-refresh', () => ({ refreshLiveStatus: mocks.refreshLive, refreshTodayData: mocks.refreshToday }));
vi.mock('@/features/solar/server/solar-forecast-service', () => ({ getSolarForecastForSite: mocks.getSolarForecast }));

vi.mock('@/lib/auth-checks', () => ({
    verifySiteAccess: mocks.verifySiteAccess
}));

vi.mock('@/features/trmnl/server/trmnl-installation-repo', () => ({
    TrmnlInstallationRepo: class {
        findByUuidWithSite = mocks.findByUuidWithSite;
        updateCarouselIndex = mocks.updateCarouselIndex;
    }
}));

vi.mock('@/lib/site-repo', () => ({
    SiteRepo: class {
        getSite = mocks.getSite;
        getLiveRefreshState = mocks.getLiveRefreshState;
        repairConnection = mocks.repairConnection;
        getSiteCurrencyCode = mocks.getSiteCurrencyCode;
    }
}));

vi.mock('@/features/rate-plans/server/tariff-repo', () => ({
    TariffRepo: class {
        getTariffsForSite = mocks.getTariffsForSite;
        getSchedulesForSite = mocks.getSchedulesForSite;
    }
}));

vi.mock('@/lib/energy-repo', () => ({
    EnergyRepo: class {
        getLatestEnergyData = mocks.getLatestEnergyData;
        getCycleAggregates = mocks.getCycleAggregates;
        getRawEnergyData = mocks.getRawEnergyData;
        getUsageByTOU = mocks.getUsageByTOU;
        static buildTariffLookupMaps = () => ({ tariffMap: new Map(), scheduleMap: new Map() });
        static aggregateUsageByTOU = () => [];
    },
    sumTodayRows: () => ({ homeKwh: 0, gridNetKwh: 0, solarKwh: 0 })
}));

vi.mock('@/lib/db', () => ({
    pool: {
        query: vi.fn()
    }
}));

import { GET } from './route';

describe('/api/trmnl/markup', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.refreshLive.mockResolvedValue(undefined);
        mocks.verifySiteAccess.mockResolvedValue(true);
        mocks.getSite.mockResolvedValue({
            id: 'site-1',
            name: 'Oakridge',
            timezone: 'America/Chicago',
            tariffs: [],
            billing_start_day: 1
        });
        mocks.getLatestEnergyData.mockResolvedValue(null);
        mocks.getCycleAggregates.mockResolvedValue([]);
        mocks.getRawEnergyData.mockResolvedValue([]);
        mocks.getTariffsForSite.mockResolvedValue([]);
        mocks.getSchedulesForSite.mockResolvedValue([]);
        mocks.getSolarForecast.mockResolvedValue({ status: 'none' });
    });

    it.each(['old', 'missing', 'future'])('does not treat a recently cached %s source as fresh SOC', async kind => {
        const timestamp = kind === 'missing' ? undefined
            : new Date(Date.now() + (kind === 'old' ? -3600000 : 3600000)).toISOString();
        mocks.getSite.mockResolvedValue({
            id: 'site-1', name: 'Home', timezone: 'UTC', tariffs: [],
            last_live_refresh_at: Date.now(), live_status_cache: { percentage_charged: 87, timestamp },
        });
        const response = await GET(new Request('https://pwusage.test/api/trmnl/markup?site_id=site-1'));
        expect(response.status).toBe(200);
        expect(response.headers.get('X-SOC-Age-Minutes')).toMatch(/^stale:/);
    });

    it.each([
        [-500, CHARGING_ICON],
        [500, DISCHARGING_ICON],
    ] as const)('only shows battery direction for fresh power (%i W)', async (battery_power, icon) => {
        const url = new URL('https://pwusage.test/api/trmnl/markup?site_id=site-1');
        url.searchParams.set('component_config', JSON.stringify({ showEnergyChart: false, showBatterySoc: false }));
        for (const offset of [-3600000, undefined, 3600000, -1000]) {
            const timestamp = offset === undefined ? undefined : new Date(Date.now() + offset).toISOString();
            mocks.getSite.mockResolvedValue({
                id: 'site-1', name: 'Home', timezone: 'UTC', tariffs: [],
                last_live_refresh_at: Date.now(), live_status_cache: { percentage_charged: 87, battery_power, timestamp },
            });
            const body = await (await GET(new Request(url))).json();
            for (const pane of [body.markup_half_horizontal, body.markup_half_vertical, body.markup_quadrant]) {
                expect(pane).not.toContain('data-chart=');
                expect(pane.includes(icon)).toBe(offset === -1000);
            }
        }
    });

    it.each([
        ['latest', -500], ['latest', 500],
        ['series', -500], ['series', 500],
    ] as const)('shows fresh %s charge without stale power direction (%i W)', async (source, battery_power) => {
        const now = Date.now();
        const timestamp = new Date(now - 5 * 60_000);
        mocks.getSite.mockResolvedValue({
            id: 'site-1', name: 'Home', timezone: 'UTC', tariffs: [],
            last_live_refresh_at: now,
            live_status_cache: { percentage_charged: 87, battery_power, timestamp: new Date(now - 3600000).toISOString() },
        });
        if (source === 'latest') {
            mocks.getLatestEnergyData.mockResolvedValue({ timestamp, batterySoc: 64 });
        } else {
            mocks.getRawEnergyData.mockResolvedValue([{
                timestamp, battery_soc: 64, load_power: 100, grid_power: 100, solar_power: 0, battery_power: 0,
            }]);
        }
        const url = new URL('https://pwusage.test/api/trmnl/markup?site_id=site-1');
        url.searchParams.set('component_config', JSON.stringify({ showEnergyChart: false, showBatterySoc: false }));
        const response = await GET(new Request(url));
        expect(response.headers.get('X-SOC-Age-Minutes')).toMatch(/^stale:/);
        const body = await response.json();
        for (const pane of [body.markup, body.markup_half_horizontal, body.markup_half_vertical, body.markup_quadrant]) {
            expect(pane.replace(/<[^>]+>/g, '').replace(/\s/g, '')).toContain('64%');
            expect(pane).not.toContain(CHARGING_ICON);
            expect(pane).not.toContain(DISCHARGING_ICON);
        }
    });

    it('reads stored data once for all layouts and prefers the narrow live cache over the site snapshot', async () => {
        const now = Date.now();
        mocks.getLiveRefreshState.mockResolvedValueOnce({
            last_live_refresh_at: now,
            live_status_cache: { percentage_charged: 42, timestamp: new Date(now).toISOString() },
        });
        const url = new URL('https://pwusage.test/api/trmnl/markup?site_id=site-1');
        url.searchParams.set('component_config', JSON.stringify({ showLoadTiming: true }));
        const response = await GET(new Request(url));
        expect(response.headers.get('X-Debug-Battery-SOC')).toBe('42');
        for (const read of [mocks.getLatestEnergyData, mocks.getCycleAggregates, mocks.getRawEnergyData,
            mocks.getTariffsForSite, mocks.getSchedulesForSite, mocks.getLiveRefreshState]) {
            expect(read).toHaveBeenCalledTimes(1);
        }
        expect(mocks.getUsageByTOU).not.toHaveBeenCalled();
    });

    it('returns DB markup on a cache miss without awaiting Tesla', async () => {
        mocks.getSite.mockResolvedValue({ id: 'site-1', name: 'Home', timezone: 'UTC', tariffs: [], refresh_token: 'r' });
        mocks.refreshLive.mockImplementation(() => new Promise(() => {}));
        const response = await GET(new Request('http://localhost/api/trmnl/markup?site_id=site-1'));
        expect(response.status).toBe(200);
        expect(mocks.refreshLive).not.toHaveBeenCalled();
        expect(mocks.after).toHaveBeenCalled();
    }, 1000);

    it('adds a ready-to-render document to site previews', async () => {
        mocks.getSite.mockResolvedValue({ id: 'site-1', name: 'Home', timezone: 'UTC', tariffs: [], refresh_token: 'r' });
        const response = await GET(new Request('http://localhost/api/trmnl/markup?site_id=site-1'));
        const body = await response.json();
        expect(body.document).toMatch(/^<!doctype html>/);
        expect(body.document).toContain(body.markup);
    });

    it.each(['site preview', 'device poll'])('draws the cached forecast through the evening on a %s', async (mode) => {
        const now = new Date('2026-12-02T18:00:00Z'); // Noon in Chicago.
        vi.useFakeTimers();
        vi.setSystemTime(now);
        try {
            const interval = (start: string, end: string, powerKw: number) => ({
                periodStart: Date.parse(start) / 1000,
                periodEnd: Date.parse(end) / 1000,
                powerKw,
            });
            mocks.getSolarForecast.mockResolvedValueOnce({
                status: 'ready',
                intervals: [
                    interval('2026-12-02T17:00:00Z', '2026-12-02T17:15:00Z', 4),
                    interval('2026-12-03T00:00:00Z', '2026-12-03T00:15:00Z', 2),
                    interval('2026-12-03T00:15:00Z', '2026-12-03T00:30:00Z', 0),
                    interval('2026-12-03T17:00:00Z', '2026-12-03T17:15:00Z', 40),
                ],
                attribution: { label: 'Forecast by Open-Meteo.', url: 'https://open-meteo.com/' },
            });

            let request = new Request('http://localhost/api/trmnl/markup?site_id=site-1');
            if (mode === 'device poll') {
                mocks.getLatestEnergyData.mockResolvedValue({ timestamp: now });
                mocks.findByUuidWithSite.mockResolvedValueOnce({
                    installation: { uuid: 'device-uuid', access_token: 'device-token', json: null },
                    site: { id: 'site-1', timezone: 'America/Chicago', tariffs: [], refresh_token: 'r' },
                });
                request = new Request('http://localhost/api/trmnl/markup?uuid=device-uuid', {
                    headers: { Authorization: 'Bearer device-token' },
                });
            }
            const response = await GET(request);
            expect(response.status).toBe(200);
            expect(response.headers.get('X-Solar-Forecast')).toBe('ready');
            const body = await response.json();
            expect(mocks.getSolarForecast).toHaveBeenCalledWith(expect.objectContaining({ id: 'site-1' }), {
                now, allowBlockingRefresh: false, scheduleBackground: mocks.after,
            });
            expect(body.markup).toContain('data-series="solar-forecast"');
            expect(body.markup).toContain('>6pm</text>');
            expect(body.markup).toContain('>5</text>'); // Today's peak sets the scale, not tomorrow's.
            expect(body.markup).toContain('Forecast by Open-Meteo.');
            for (const pane of [body.markup_half_horizontal, body.markup_half_vertical, body.markup_quadrant]) {
                expect(pane).not.toContain('data-series="solar-forecast"');
                expect(pane).not.toContain('Forecast by Open-Meteo.');
            }
            if (mode === 'site preview') expect(body.document).toContain(body.markup);
        } finally {
            vi.useRealTimers();
        }
    });

    it('skips the forecast lookup when the chart is disabled', async () => {
        const url = new URL('http://localhost/api/trmnl/markup?site_id=site-1');
        url.searchParams.set('component_config', JSON.stringify({ showEnergyChart: false }));
        const response = await GET(new Request(url));
        expect(response.status).toBe(200);
        expect(mocks.getSolarForecast).not.toHaveBeenCalled();
    });

    it('still returns the measured chart when the forecast lookup fails', async () => {
        mocks.getSolarForecast.mockRejectedValueOnce(new Error('Cache read failed'));
        const now = Date.now();
        mocks.getRawEnergyData.mockResolvedValueOnce([60, 55].map((minutesAgo) => ({
            timestamp: new Date(now - minutesAgo * 60_000),
            load_power: 100,
            solar_power: 100,
            battery_power: 0,
            battery_soc: minutesAgo,
        })));
        const response = await GET(new Request('http://localhost/api/trmnl/markup?site_id=site-1'));
        expect(response.status).toBe(200);
        const { markup, markup_half_horizontal, markup_half_vertical, markup_quadrant } = await response.json();
        for (const pane of [markup_half_horizontal, markup_half_vertical, markup_quadrant]) {
            expect(pane).toContain('data-chart="energy"');
            expect(pane).toContain('data-chart="battery"');
            const [energy, battery] = pane.split('data-chart="battery"');
            expect(energy).toContain('<path d="M');
            expect(battery).toContain('<path d="M');
        }
        expect(markup).toContain('>Solar</span>');
        expect(markup).not.toContain('data-series="solar-forecast"');
    });

    it.each(['uncertain', 'reconnect_required'])('renders stored data and a reconnect message for %s', async state => {
        mocks.getSite.mockResolvedValue({ id: 'site-1', name: 'Home', timezone: 'UTC', tariffs: [], refresh_token: 'r', tesla_refresh_state: state });
        const response = await GET(new Request('http://localhost/api/trmnl/markup?site_id=site-1'));
        const body = await response.json();
        expect(response.status).toBe(200);
        expect(body.markup_half_vertical).toContain('class="view view--half_vertical"');
        expect(body.markup_half_horizontal).toContain('class="view view--half_horizontal"');
        expect(body.markup_quadrant).toContain('class="view view--quadrant"');
        for (const markup of Object.values(body)) expect(markup).toContain('Reconnect Tesla to update your data.');
        expect(mocks.refreshLive).not.toHaveBeenCalled();
        expect(mocks.after).not.toHaveBeenCalled();
    });

    it('fails the connection over to a healthy member instead of rendering the reconnect state', async () => {
        vi.stubEnv('SITE_MEMBERSHIP_ENABLED', 'true');
        try {
            mocks.getSite
                .mockResolvedValueOnce({ id: 'site-1', name: 'Home', timezone: 'UTC', tariffs: [], refresh_token: 'r', tesla_refresh_state: 'reconnect_required' })
                .mockResolvedValue({ id: 'site-1', name: 'Home', timezone: 'UTC', tariffs: [], refresh_token: 'r2', tesla_refresh_state: 'ready' });
            mocks.repairConnection.mockResolvedValue('member-2');
            const response = await GET(new Request('http://localhost/api/trmnl/markup?site_id=site-1'));
            const body = await response.json();
            expect(mocks.repairConnection).toHaveBeenCalledWith('site-1');
            for (const markup of Object.values(body)) expect(markup).not.toContain('Reconnect Tesla to update your data.');
            expect(mocks.after).toHaveBeenCalled();
        } finally { vi.unstubAllEnvs(); }
    });

    it('renders live and chart sections while clearly withholding an incompletely priced bill',async()=>{
        const {IncompleteTariffAttributionError}=await import('@/lib/energy-history/incomplete-tariff-attribution');
        mocks.getCycleAggregates.mockRejectedValueOnce(new IncompleteTariffAttributionError());
        const response=await GET(new Request('http://localhost/api/trmnl/markup?site_id=site-1&component_config='+encodeURIComponent(JSON.stringify({showEstimatedBill:true,showEnergyChart:true}))));
        expect(response.status).toBe(200);
        const body=await response.json();
        expect(body.markup).toContain('Pricing unavailable');
        expect(body.markup).toContain('--');
        expect(response.headers.get('X-Billing-Status')).toBe('incomplete-attribution');
    });
    it('augments the site name with the generation timestamp in the site timezone', async () => {
        const mockTime = new Date('2026-05-20T12:30:00Z'); // 12:30 UTC -> 7:30 AM in America/Chicago
        vi.useFakeTimers();
        vi.setSystemTime(mockTime);

        const response = await GET(new Request('http://localhost/api/trmnl/markup?site_id=site-1'));
        const body = await response.json();

        expect(body.markup).toContain('Oakridge @ 7:30am');

        vi.useRealTimers();
    });

    function devicePoll(json: unknown, overrides: Record<string, unknown> = {}) {
        mocks.findByUuidWithSite.mockResolvedValue({
            installation: {
                id: 'inst-1',
                uuid: 'device-uuid-1',
                access_token: 'device-token',
                json,
            },
            installerEmailVerified: true,
            site: {
                id: 'site-1',
                name: 'Oakridge',
                timezone: 'America/Chicago',
                tariffs: [],
                billing_start_day: 1,
                refresh_token: 'r',
                ...overrides,
            },
        });

        return GET(new Request('http://localhost/api/trmnl/markup?uuid=device-uuid-1', {
            headers: { Authorization: 'Bearer device-token' },
        }));
    }

    describe('device reading age', () => {
        const now = Date.parse('2026-12-29T15:00:00Z');
        beforeEach(() => {
            vi.useFakeTimers({ toFake: ['Date'] });
            vi.setSystemTime(now);
            vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
            vi.stubEnv('SITE_MEMBERSHIP_ENABLED', 'true');
            mocks.repairConnection.mockResolvedValue(null);
        });
        afterEach(() => {
            vi.useRealTimers();
            vi.unstubAllEnvs();
        });

        it('replaces every layout at one hour, keeps refreshing and restores the dashboard automatically', async () => {
            mocks.getLatestEnergyData.mockResolvedValue({ timestamp: new Date(now - 3600000) });
            const response = await devicePoll(null);
            expect(response.headers.get('X-Data-Age-Minutes')).toBe('60.0');
            expect(response.headers.get('X-Tesla-Connection')).toBe('connected');
            const body = await response.json();
            for (const key of ['markup', 'markup_half_vertical', 'markup_half_horizontal', 'markup_quadrant']) {
                expect(body[key]).toContain('Readings delayed');
                expect(body[key]).toContain('Dec 29, 2026, 8:00 AM');
                expect(body[key]).toContain('data:image/png');
                expect(body[key]).not.toContain('Oakridge @');
            }
            const link = new URL(mocks.toDataURL.mock.calls[0][0]);
            expect(link.searchParams.get('to')).toBe('/account');
            expect(link.href).not.toContain('device-uuid');
            await mocks.after.mock.calls[0][0]();
            expect(mocks.refreshToday).toHaveBeenCalled();
            expect(mocks.after).toHaveBeenCalledTimes(1);
            expect(mocks.countActivity).not.toHaveBeenCalled();
            mocks.getLatestEnergyData.mockResolvedValue({ timestamp: new Date(now - 3599999) });
            expect((await (await devicePoll(null)).json()).markup).toContain('Oakridge @');
        });

        it.each([{ auth_status: 'revoked' }, { refresh_token: null }])('shows a reconnect QR even before the last reading ages out for %o', async state => {
            mocks.getLatestEnergyData.mockResolvedValue({ timestamp: new Date(now - 60000) });
            const response = await devicePoll(null, state);
            expect((await response.json()).markup).toContain('Scan to reconnect Tesla');
            expect(mocks.repairConnection).toHaveBeenCalledWith('site-1');
            expect(mocks.after).not.toHaveBeenCalled();
        });

        it('keeps the dashboard after successful shared Home failover', async () => {
            mocks.getLatestEnergyData.mockResolvedValue({ timestamp: new Date(now) });
            mocks.repairConnection.mockResolvedValue('member-2');
            mocks.getSite.mockResolvedValue({ id: 'site-1', name: 'Shared', refresh_token: 'other', tariffs: [], timezone: 'UTC' });
            expect((await (await devicePoll(null, { refresh_token: null })).json()).markup).toContain('Shared @');
            expect(mocks.toDataURL).not.toHaveBeenCalled();
        });

        it('uses newer energy rows from a concurrent import and ignores future timestamps', async () => {
            mocks.getLatestEnergyData.mockResolvedValue({ timestamp: new Date(now + 60000) });
            mocks.getRawEnergyData.mockResolvedValue([{
                timestamp: new Date(now - 300000), load_power: 100, grid_power: 100, solar_power: 0, battery_power: 0,
            }]);
            const response = await devicePoll(null);
            expect(response.headers.get('X-Data-Age-Minutes')).toBe('5.0');
            expect((await response.json()).markup).toContain('Oakridge @');
        });

        it('does not let a recent live battery sample hide old energy readings', async () => {
            vi.stubEnv('ACCOUNTS_SIGN_IN', 'off');
            mocks.getLatestEnergyData.mockResolvedValue({ timestamp: new Date('2026-10-15T04:30:00Z') });
            const response = await devicePoll(null, {
                last_live_refresh_at: now, live_status_cache: { timestamp: new Date(now).toISOString(), percentage_charged: 86 },
            });
            expect((await response.json()).markup).toContain('Oct 14, 2026, 11:30 PM');
            expect(new URL(mocks.toDataURL.mock.calls[0][0]).searchParams.get('to')).toBe('/login');
        });

        it('counts a verified dashboard after rendering, using poll time even across midnight', async () => {
            const poll = new Date('2026-12-02T05:59:59Z');
            vi.setSystemTime(poll);
            mocks.getLatestEnergyData.mockResolvedValue({ timestamp: poll });
            const response = await devicePoll(null);
            expect(response.status).toBe(200);
            expect(mocks.countActivity).not.toHaveBeenCalled();
            vi.setSystemTime(new Date('2026-12-02T06:00:01Z'));
            for (const [run] of mocks.after.mock.calls) await run();
            expect(mocks.countActivity).toHaveBeenCalledExactlyOnceWith('site-1', poll, 'America/Chicago');
        });

        it('does not count a preview or a failed device load', async () => {
            mocks.getLatestEnergyData.mockResolvedValueOnce({ timestamp: new Date(now) })
                .mockRejectedValueOnce(new Error('unavailable'));
            expect((await GET(new Request('http://localhost/api/trmnl/markup?site_id=site-1'))).status).toBe(200);
            expect((await devicePoll(null)).status).toBe(500);
            for (const [run] of mocks.after.mock.calls) await run();
            expect(mocks.countActivity).not.toHaveBeenCalled();
        });

        it('does not invent a timestamp or demand reconnection during initial sync', async () => {
            const response = await devicePoll(null);
            expect((await response.json()).markup).toContain('Waiting for readings');
            expect(response.headers.get('X-Data-Age-Minutes')).toBe('none');
            for (const [run] of mocks.after.mock.calls) await run();
            expect(mocks.refreshToday).toHaveBeenCalled();
            expect(mocks.countActivity).not.toHaveBeenCalled();
        });
    });

    // Session revocation (sign-out-everywhere) must not affect TRMNL device
    // polling: devices authenticate with installation bearer tokens, never
    // site_auth. This test forces the human authz check to fail and still
    // expects the device path to render.
    it('renders device (uuid) polls authenticated by installation bearer token without consulting session auth', async () => {
        mocks.getLatestEnergyData.mockResolvedValue({ timestamp: new Date() });
        mocks.verifySiteAccess.mockResolvedValue(false); // revoked human session
        const response = await devicePoll(null);
        expect(response.status).toBe(200);
        const body = await response.json();
        expect(body.markup).toContain('Oakridge');
        expect(body).not.toHaveProperty('document');
        // Human session authz must not be consulted on the device path.
        expect(mocks.verifySiteAccess).not.toHaveBeenCalled();
    });

    it('logs a fixed carousel failure without installation or database details', async () => {
        const response = await devicePoll({ component_screens: [{ id: 'first' }, { id: 'second' }] });
        expect(response.status).toBe(200);
        mocks.updateCarouselIndex.mockRejectedValueOnce(new Error('private-fixture'));
        await mocks.after.mock.calls[0][0]();
        expect(mocks.updateCarouselIndex.mock.calls.length).toBe(1);
        expect(mocks.logEvent.mock.calls.some(args => args[1] === 'trmnl.markup.carousel-failed'
            && JSON.stringify(args[2]) === JSON.stringify({ errorName: 'Error' }))).toBe(true);
    });

    it('handles rejected setup QR generation without exposing the exception', async () => {
        mocks.toDataURL.mockRejectedValueOnce(new Error('private-fixture'));
        const res = await GET(new Request('http://localhost/api/trmnl/markup?uuid=fixture'));
        expect(res.status).toBe(500);
        expect((await res.json()).error === 'Unable to render TRMNL.').toBe(true);
        expect(mocks.logEvent.mock.calls.some(args => args[1] === 'trmnl.markup.failed'
            && JSON.stringify(args[2]) === JSON.stringify({ errorName: 'Error' }))).toBe(true);
    });

    it('keeps lookup failures out of markup responses and logs', async () => {
        mocks.findByUuidWithSite.mockRejectedValueOnce(new Error('private-fixture'));
        const res = await GET(new Request('http://localhost/api/trmnl/markup?uuid=fixture', { headers: { Authorization: 'Bearer fixture' } }));
        expect(res.status).toBe(500);
        expect((await res.text()).includes('private-fixture')).toBe(false);
        expect(mocks.logEvent.mock.calls.some(args => args[1] === 'trmnl.markup.failed'
            && JSON.stringify(args[2]) === JSON.stringify({ errorName: 'Error' }))).toBe(true);
    });

    it('uses the same recovery screen for missing and rejected credentials', async () => {
        const url = 'https://example.test/api/trmnl/markup?uuid=display';
        const missing = await GET(new Request(url));
        expect(mocks.findByUuidWithSite).not.toHaveBeenCalled();
        mocks.findByUuidWithSite.mockResolvedValueOnce(undefined);
        const denied = await GET(new Request(url, { headers: { Authorization: 'Bearer wrong' } }));
        expect(mocks.findByUuidWithSite).toHaveBeenCalledWith('display', { includeTokens: true, deviceToken: 'wrong' });
        expect(denied.status).toBe(missing.status);
        expect(await denied.json()).toEqual(await missing.json());
        expect(mocks.logEvent).toHaveBeenCalledWith('warn', 'trmnl.markup.unauthorized');
        expect(mocks.verifySiteAccess).not.toHaveBeenCalled();
    });

    describe('email pause for unverified installers', () => {
        const device = (installerEmailVerified: boolean | null | undefined) => {
            mocks.getLatestEnergyData.mockResolvedValue({ timestamp: new Date() });
            mocks.findByUuidWithSite.mockResolvedValue({
                installation: { id: 7, uuid: 'device-uuid-1', access_token: 'device-token', json: null },
                site: { id: 'site-1', name: 'Oakridge', timezone: 'America/Chicago', tariffs: [], billing_start_day: 1, refresh_token: 'r' },
                installerEmailVerified,
            });
            return GET(new Request('http://localhost/api/trmnl/markup?uuid=device-uuid-1', {
                headers: { Authorization: 'Bearer device-token' },
            }));
        };
        const qrPayload = () => String(mocks.toDataURL.mock.calls.at(-1)?.[0]);

        beforeEach(() => {
            vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
            mocks.toDataURL.mockClear();
            mocks.logEvent.mockClear();
        });
        afterEach(() => { vi.unstubAllEnvs(); });

        it('shows the confirm-email QR, routed through /continue to /account, while the installer is unconfirmed', async () => {
            const response = await device(false);
            const body = await response.json();

            expect(response.status).toBe(200);
            expect(body.markup_half_vertical).toContain('class="view view--half_vertical"');
            expect(body.markup_half_horizontal).toContain('class="view view--half_horizontal"');
            expect(body.markup_quadrant).toContain('class="view view--quadrant"');
            expect(body.markup).toContain('layout--col');
            expect(body.markup_half_vertical).toContain('layout--col');
            expect(body.markup_half_horizontal).toContain('layout--row');
            expect(body.markup_quadrant).toContain('layout--row');
            expect(body.markup).toContain('<span class="title title--small">Confirm your email</span>');
            expect(body.markup).toContain('<span class="label">Scan to confirm</span>');
            expect(body.markup).not.toContain('Oakridge');
            expect(qrPayload()).toContain('/continue?to=%2Faccount');
            expect(mocks.after).not.toHaveBeenCalled();
            expect(mocks.logEvent).toHaveBeenCalledWith('info', 'trmnl.markup.email-paused', {
                installation: expect.stringMatching(/^[0-9a-f]{16}$/),
            });
            expect(JSON.stringify(mocks.logEvent.mock.calls)).not.toContain('"7"');
        });

        it.each([true, null, undefined])('renders the normal screen when the installer check is %s', async installerEmailVerified => {
            const response = await device(installerEmailVerified);
            const body = await response.json();
            expect(body.markup).toContain('Oakridge');
            expect(body.markup).not.toContain('Confirm your email');
            expect(mocks.logEvent).not.toHaveBeenCalledWith('info', 'trmnl.markup.email-paused', expect.anything());
            for (const [run] of mocks.after.mock.calls) await run();
            expect(mocks.countActivity).toHaveBeenCalledTimes(installerEmailVerified === true ? 1 : 0);
        });

        it('renders the normal screen while the switch is off', async () => {
            vi.stubEnv('ACCOUNTS_SIGN_IN', 'off');
            const body = await (await device(false)).json();
            for (const [run] of mocks.after.mock.calls) await run();
            expect(mocks.countActivity).not.toHaveBeenCalled();
            expect(body.markup).toContain('Oakridge');
            expect(body.markup).not.toContain('Confirm your email');
        });

        it('never pauses site preview', async () => {
            mocks.verifySiteAccess.mockResolvedValue(true);
            mocks.getSite.mockResolvedValue({ id: 'site-1', name: 'Oakridge', timezone: 'America/Chicago', tariffs: [] });
            const body = await (await GET(new Request('http://localhost/api/trmnl/markup?site_id=site-1'))).json();
            expect(body.markup).toContain('Oakridge');
            expect(body.markup).not.toContain('Confirm your email');
        });

        it('refuses a bad bearer before checking the email pause', async () => {
            mocks.findByUuidWithSite.mockResolvedValueOnce(undefined);
            const body = await (await GET(new Request('http://localhost/api/trmnl/markup?uuid=device-uuid-1', {
                headers: { Authorization: 'Bearer wrong-token' },
            }))).json();
            expect(body.markup).toContain('Setup Required');
            const link = new URL(qrPayload());
            expect(link.pathname).toBe('/continue');
            expect(link.searchParams.get('to')).toBe('/trmnl/recover');
            expect(qrPayload()).not.toContain('device-uuid-1');
            expect(mocks.logEvent).not.toHaveBeenCalledWith('info', 'trmnl.markup.email-paused', expect.anything());
        });
    });

    // Preview mode is human auth: it must go through verifySiteAccess, which
    // now enforces active status and session_version.
    it('rejects preview (site_id) polls when the human session is revoked', async () => {
        mocks.verifySiteAccess.mockResolvedValue(false);

        const response = await GET(new Request('http://localhost/api/trmnl/markup?site_id=site-1'));

        expect(response.status).toBe(401);
        expect(mocks.verifySiteAccess).toHaveBeenCalledWith('site-1');
        expect(mocks.getSite).not.toHaveBeenCalled();
    });
});
