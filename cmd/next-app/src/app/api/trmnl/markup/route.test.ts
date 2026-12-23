import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CHARGING_ICON, DISCHARGING_ICON } from '@/lib/trmnl/icons';

const mocks = vi.hoisted(() => {
    return {
        logEvent: vi.fn(),
        toDataURL: vi.fn<(payload: string, options?: unknown) => Promise<string>>(async () => 'data:image/png;base64,QR'),
        verifySiteAccess: vi.fn(),
        updateCarouselIndex: vi.fn(),
        findByUuidWithSite: vi.fn(),
        getSite: vi.fn(),
        repairConnection: vi.fn(),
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
vi.mock('@/lib/solar-forecast-service', () => ({ getSolarForecastForSite: mocks.getSolarForecast }));

vi.mock('@/lib/auth-checks', () => ({
    verifySiteAccess: mocks.verifySiteAccess
}));

vi.mock('@/lib/trmnl-installation-repo', () => ({
    TrmnlInstallationRepo: class {
        findByUuidWithSite = mocks.findByUuidWithSite;
        updateCarouselIndex = mocks.updateCarouselIndex;
    }
}));

vi.mock('@/lib/site-repo', () => ({
    SiteRepo: class {
        getSite = mocks.getSite;
        repairConnection = mocks.repairConnection;
        getSiteCurrencyCode = mocks.getSiteCurrencyCode;
    }
}));

vi.mock('@/lib/tariff-repo', () => ({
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
                mocks.findByUuidWithSite.mockResolvedValueOnce({
                    installation: { uuid: 'device-uuid', access_token: 'device-token', json: null },
                    site: { id: 'site-1', timezone: 'America/Chicago', tariffs: [] },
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
        const {IncompleteTariffAttributionError}=await import('@/lib/billing-availability');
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

    function devicePoll(json: unknown) {
        mocks.findByUuidWithSite.mockResolvedValue({
            installation: {
                id: 'inst-1',
                uuid: 'device-uuid-1',
                access_token: 'device-token',
                json,
            },
            site: {
                id: 'site-1',
                name: 'Oakridge',
                timezone: 'America/Chicago',
                tariffs: [],
                billing_start_day: 1,
            },
        });

        return GET(new Request('http://localhost/api/trmnl/markup?uuid=device-uuid-1', {
            headers: { Authorization: 'Bearer device-token' },
        }));
    }

    // Session revocation (sign-out-everywhere) must not affect TRMNL device
    // polling: devices authenticate with installation bearer tokens, never
    // site_auth. This test forces the human authz check to fail and still
    // expects the device path to render.
    it('renders device (uuid) polls authenticated by installation bearer token without consulting session auth', async () => {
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
        mocks.findByUuidWithSite.mockResolvedValueOnce(null);
        mocks.toDataURL.mockRejectedValueOnce(new Error('private-fixture'));
        const res = await GET(new Request('http://localhost/api/trmnl/markup?uuid=fixture'));
        expect(res.status).toBe(500);
        expect((await res.json()).error === 'Unable to render TRMNL.').toBe(true);
        expect(mocks.logEvent.mock.calls.some(args => args[1] === 'trmnl.markup.failed'
            && JSON.stringify(args[2]) === JSON.stringify({ errorName: 'Error' }))).toBe(true);
    });

    it('keeps lookup failures out of markup responses and logs', async () => {
        mocks.findByUuidWithSite.mockRejectedValueOnce(new Error('private-fixture'));
        const res = await GET(new Request('http://localhost/api/trmnl/markup?uuid=fixture'));
        expect(res.status).toBe(500);
        expect((await res.text()).includes('private-fixture')).toBe(false);
        expect(mocks.logEvent.mock.calls.some(args => args[1] === 'trmnl.markup.failed'
            && JSON.stringify(args[2]) === JSON.stringify({ errorName: 'Error' }))).toBe(true);
    });

    it('rejects a device poll whose bearer token does not match the installation', async () => {
        mocks.verifySiteAccess.mockResolvedValue(false);
        mocks.findByUuidWithSite.mockResolvedValue({
            installation: {
                id: 'inst-1',
                uuid: 'device-uuid-1',
                access_token: 'device-token',
                json: null,
            },
            site: {
                id: 'site-1',
                name: 'Oakridge',
                timezone: 'America/Chicago',
                tariffs: [],
                billing_start_day: 1,
            },
        });

        const info = vi.spyOn(console, 'log').mockImplementation(() => {});
        const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            const response = await GET(new Request('http://localhost/api/trmnl/markup?uuid=device-uuid-1', {
                headers: { Authorization: 'Bearer wrong-token' },
            }));

            expect(info.mock.calls.length + warning.mock.calls.length).toBe(0);
            expect(mocks.logEvent.mock.calls.some(args => args.length === 2 && args[1] === 'trmnl.markup.unauthorized')).toBe(true);
            const body = await response.json();
            expect(body.markup.includes('Plugin Auth Failed')).toBe(true);
        } finally {
            info.mockRestore();
            warning.mockRestore();
        }
        expect(mocks.verifySiteAccess).not.toHaveBeenCalled();
    });

    describe('email pause for unverified installers', () => {
        const device = (installerEmailVerified: boolean | null | undefined) => {
            mocks.findByUuidWithSite.mockResolvedValue({
                installation: { id: 7, uuid: 'device-uuid-1', access_token: 'device-token', json: null },
                site: { id: 'site-1', name: 'Oakridge', timezone: 'America/Chicago', tariffs: [], billing_start_day: 1 },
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
        });

        it('renders the normal screen while the switch is off', async () => {
            vi.stubEnv('ACCOUNTS_SIGN_IN', 'off');
            const body = await (await device(false)).json();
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
            mocks.findByUuidWithSite.mockResolvedValue({
                installation: { id: 7, uuid: 'device-uuid-1', access_token: 'device-token', json: null },
                site: { id: 'site-1', name: 'Oakridge', timezone: 'America/Chicago', tariffs: [] },
                installerEmailVerified: false,
            });
            const body = await (await GET(new Request('http://localhost/api/trmnl/markup?uuid=device-uuid-1', {
                headers: { Authorization: 'Bearer wrong-token' },
            }))).json();
            expect(body.markup).toContain('Plugin Auth Failed');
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
