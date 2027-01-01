import { after } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement, ReactNode } from 'react';

const {
    loadMock,
    installationsMock,
    memberEmailsMock,
    timelineMock,
    currentUserMock,
    currentSessionMock,
    readHomeAdminRequestMock,
    connectionMock,
    warmWasmMock,
    loadBillOutlookMock,
    getSolarForecastMock,
    evaluateSmartShiftMock,
    reauthMock,
    readCurrentBillingMock,
    getEvForecastMock,
    touchActivityMock,
    logEventMock,
    verifySiteAccessMock,
    loadHouseholdPatternMock,
    listOrSeedJobsMock,
    jobCookies,
} = vi.hoisted(() => ({
    loadMock: vi.fn(),
    installationsMock: vi.fn(),
    memberEmailsMock: vi.fn(),
    timelineMock: vi.fn(),
    currentUserMock: vi.fn(),
    currentSessionMock: vi.fn(),
    readHomeAdminRequestMock: vi.fn(),
    connectionMock: vi.fn(),
    warmWasmMock: vi.fn(),
    loadBillOutlookMock: vi.fn(),
    getSolarForecastMock: vi.fn(),
    evaluateSmartShiftMock: vi.fn(),
    reauthMock: vi.fn(),
    readCurrentBillingMock: vi.fn(),
    getEvForecastMock: vi.fn(),
    touchActivityMock: vi.fn(),
    logEventMock: vi.fn(),
    verifySiteAccessMock: vi.fn(),
    loadHouseholdPatternMock: vi.fn(),
    listOrSeedJobsMock: vi.fn(),
    // Smart Shift pick and tab cookies by name; every other cookie reads as a session token.
    jobCookies: {} as Record<string, string>,
}));

vi.mock('next/headers', () => ({
    cookies: async () => ({
        get: (name: string) => {
            if (name.startsWith('smart_shift_job_') || name === 'pwusage_last_site_tab') {
                return name in jobCookies ? { value: jobCookies[name] } : undefined;
            }
            return { value: 'token' };
        },
    }),
}));
vi.mock('next/server', () => ({ after: vi.fn() }));
const returningMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/site-repo', () => ({ SiteRepo: class { isReturningSetup = returningMock; } }));
vi.mock('@/lib/site-service', () => ({ SiteService: class { loadSitePageData = loadMock; } }));
vi.mock('@/features/trmnl/server/trmnl-service', () => ({ TrmnlService: class { getInstallationsBySiteId = installationsMock; } }));
vi.mock('@/lib/user-repo', () => ({ UserRepo: class { getSiteMemberEmails = memberEmailsMock; } }));
vi.mock('@/features/rate-plans/server/tariff-timeline-repo', () => ({ TariffTimelineRepo: class { getTimeline = timelineMock; } }));
vi.mock('@/lib/auth-checks', () => ({ getCurrentSession: currentSessionMock, getCurrentUser: currentUserMock, verifySiteAccess: verifySiteAccessMock }));
vi.mock('@/lib/home-admin-request', () => ({
    readHomeAdminRequest: readHomeAdminRequestMock,
}));
vi.mock('@/lib/reauth', () => ({ resolveReauthReason: reauthMock }));
vi.mock('@/lib/tesla-client-factory', () => ({ getSiteConnectionTokens: connectionMock }));

const ensureCore = vi.hoisted(() => vi.fn());
const coreStarted = vi.hoisted(() => vi.fn(() => false));
vi.mock('@/lib/pwusage-core-wasm', () => ({
    warmPWUsageCoreWasm: warmWasmMock,
    ensurePWUsageCoreWasm: ensureCore,
    isPWUsageCoreWasmStarted: coreStarted,
}));
vi.mock('@/features/billing/server/bill-outlook-service', () => ({ loadBillOutlookViewModel: loadBillOutlookMock }));
vi.mock('@/features/load-planning/server/household-pattern-service', () => ({ loadHouseholdPatternForSite: loadHouseholdPatternMock }));
vi.mock('@/features/load-planning/server/jobs-repo', () => ({ SmartShiftJobsRepo: class { listOrSeed = listOrSeedJobsMock; } }));
vi.mock('@/features/solar/server/solar-forecast-service', () => ({ getSolarForecastForSite: getSolarForecastMock }));
vi.mock('@/features/smart-shift/server/evaluate', () => ({ evaluateSmartShiftForSite: evaluateSmartShiftMock }));
vi.mock('@/lib/observability', async importOriginal => ({
    ...(await importOriginal<typeof import('@/lib/observability')>()),
    logEvent: logEventMock,
}));
vi.mock('@/features/full-history/server/site-activity', () => ({ touchSiteActivity: touchActivityMock }));
vi.mock('@/features/billing/server/current-billing-service', () => ({ readCurrentBilling: readCurrentBillingMock }));
vi.mock('@/features/ev-calendar/server/ev-calendar-forecast-service', () => ({
    getEvCalendarForecastForSite: getEvForecastMock,
    EV_FORECAST_BILLING_OPTIONS: { includeOutlook: false, includeLoadTimingTimeline: true, loadTimingHorizonDays: 11, refreshStale: false },
}));
// Client components are opaque here: the test inspects which one the page chose.
vi.mock('@/features/dashboard/components/SiteTabPanels', () => ({
    LazyHistoryTab: function LazyHistoryTab() { return null; },
    LazySettingsView: function LazySettingsView() { return null; },
    LazySmartShiftView: function LazySmartShiftView() { return null; },
}));
vi.mock('@/features/dashboard/components/SiteTabs', () => ({ SiteTabs: function SiteTabs() { return null; } }));
vi.mock('@/features/solar/components/SolarOnboardingBanner', () => ({ SolarOnboardingBanner: function SolarOnboardingBanner() { return null; } }));
vi.mock('@/features/dashboard/components/HomeAdminRequestCard', () => ({ HomeAdminRequestCard: function HomeAdminRequestCard() { return null; } }));
vi.mock('@/features/estimated-bill/components/EstimatedBillView', () => ({ EstimatedBillView: function EstimatedBillView() { return null; } }));
vi.mock('@/features/billing/components/BillSummary', () => ({ BillSummary: () => null }));
vi.mock('@/features/billing/components/BillDateNav', () => ({ BillDateNav: () => null }));
vi.mock('@/features/history/components/DataSyncer', () => ({ DataSyncer: () => null }));
vi.mock('@/features/dashboard/components/SiteSetup', () => ({ SiteSetup: () => null }));

import { renderToStaticMarkup } from 'react-dom/server';
import { SignInRequired } from '@/components/auth/SignInRequired';
import { smartShiftJobCookieName } from '@/features/smart-shift/domain/job-pick';
import SitePage, { maxDuration } from './page';

function readyResult(view: string) {
    return {
        status: 'ready',
        site: { id: 's1', name: 'Home', timezone: 'UTC', timezone_display_mode: 'SITE', installed: new Date('2023-11-14T17:09:47Z'), tariffs: [] },
        billingDay: 1, prevDateStr: '2026-10-01', nextDateStr: '2026-12-01', isCurrentPeriod: true,
        dateRangeLabel: 'Nov 1 - Dec 1, 2026', currentMonthVal: '2026-11', fullBillDateStr: '2026-11-01',
        usage: view === 'bill' ? [] : null, historyRevision: view === 'bill' ? 'rev-1' : null, activeTariffId: undefined, activeTouName: undefined,
        currencySymbol: '$', dateStr: '2026-11-19',
        start: new Date('2026-11-01T00:00:00Z'), end: new Date('2026-12-01T00:00:00Z'), refDate: new Date('2026-11-19T00:00:00Z'),
    };
}

type Element = ReactElement<{ children?: ReactNode; activeTab?: string }>;

function findByName(node: ReactNode, name: string): Element | null {
    if (!node || typeof node !== 'object' || !('props' in node)) return null;
    const element = node as Element;
    if (typeof element.type === 'function' && element.type.name === name) return element;
    const children = element.props.children;
    for (const child of Array.isArray(children) ? children : [children]) {
        const found = findByName(child as ReactNode, name);
        if (found) return found;
    }
    return null;
}

/** The SiteTabs element in the page tree, and the single panel it holds. */
function findTabs(node: ReactNode): Element | null {
    if (!node || typeof node !== 'object' || !('props' in node)) return null;
    const element = node as Element;
    if (typeof element.type === 'function' && element.type.name === 'SiteTabs') return element;
    const children = element.props.children;
    for (const child of Array.isArray(children) ? children : [children]) {
        const found = findTabs(child as ReactNode);
        if (found) return found;
    }
    return null;
}

async function render(view?: string, section?: string, date?: string) {
    loadMock.mockResolvedValue(
        readyResult(view === 'history' || view === 'settings' || view === 'smart-shift' ? view : 'bill'),
    );
    const tree = await SitePage({
        params: Promise.resolve({ id: 's1' }),
        searchParams: Promise.resolve({
            ...(view ? { view } : {}),
            ...(section ? { section } : {}),
            ...(date ? { date } : {}),
        }),
    });
    const tabs = findTabs(tree as ReactNode);
    const dataSyncer = findByName(tree as ReactNode, 'DataSyncer');
    const panel = tabs?.props.children as ReactElement | undefined;
    return { tree, tabs, dataSyncer, panel, panelProps: panel?.props, panelName: (panel?.type as { name?: string } | undefined)?.name };
}

describe('site page route config', () => {
    it('allows the Hobby maximum so cold Smart Shift renders outlive the 10 s project default', () => {
        expect(maxDuration).toBe(60);
    });
});

describe('site page tabs', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        for (const name of Object.keys(jobCookies)) delete jobCookies[name];
        reauthMock.mockResolvedValue(null);
        currentSessionMock.mockResolvedValue(null);
        readHomeAdminRequestMock.mockResolvedValue(null);
        connectionMock.mockResolvedValue({ refresh_token: 'r' });
        installationsMock.mockResolvedValue([]);
        memberEmailsMock.mockResolvedValue(['a@example.com']);
        currentUserMock.mockResolvedValue({ id: 'u1' });
        timelineMock.mockResolvedValue(null);
        loadBillOutlookMock.mockResolvedValue({ siteId: 's1' });
        getSolarForecastMock.mockResolvedValue({ status: 'none' });
        loadHouseholdPatternMock.mockResolvedValue({ computedAt: '2026-11-19T00:00:00Z', pattern: { availability: 'unavailable' } });
        listOrSeedJobsMock.mockResolvedValue([]);
        readCurrentBillingMock.mockResolvedValue({ status: 'not-found' });
        getEvForecastMock.mockResolvedValue(null);
        evaluateSmartShiftMock.mockResolvedValue({
            state: 'no-jobs',
            site: { id: 's1', name: 'Home', timezone: 'UTC' },
            currencyCode: 'USD',
            nowSec: 1000,
            billingCycleEndSec: 2000,
            balanceSourceTimeSec: null,
            minorUnit: 0.01,
            jobs: [],
            selectedJobId: null,
            timing: null,
            evaluations: [],
            unavailableReason: null,
            usesSolar: false,
            solarAttribution: null,
            forecastStatus: 'none',
            forecastFetchedAtSec: null,
            energyDataThrough: null,
            calculatedAt: '2026-11-19T00:00:00Z',
        });
    });

    describe('background Core warmup', () => {
        beforeEach(() => {
            verifySiteAccessMock.mockResolvedValue(true);
            vi.stubEnv('PWUSAGE_WASM_BACKGROUND', '1');
        });
        afterEach(() => {
            vi.unstubAllEnvs();
            verifySiteAccessMock.mockReset();
        });

        it.each(['history', 'settings', 'bill', 'smart-shift'])('renders %s while Core is pending', async tab => {
            const gate = Promise.withResolvers<void>();
            ensureCore.mockReturnValueOnce(gate.promise);
            await render(tab);
            expect(ensureCore).toHaveBeenCalledOnce();
            expect(ensureCore).toHaveBeenCalledBefore(loadMock);
            expect(warmWasmMock).not.toHaveBeenCalled();
            const task = vi.mocked(after).mock.calls.find(([work]) => work instanceof Promise)?.[0];
            expect(task).toBeInstanceOf(Promise);
            gate.resolve();
            await expect(task).resolves.toBeUndefined();
        });

        it('avoids registering more work once the shared loader has started', async () => {
            coreStarted.mockReturnValueOnce(true);
            await render('bill');
            expect(ensureCore).not.toHaveBeenCalled();
            expect(warmWasmMock).not.toHaveBeenCalled();
        });

        it('continues rendering when the host cannot extend the request', async () => {
            ensureCore.mockResolvedValueOnce(undefined);
            vi.mocked(after).mockImplementationOnce(() => { throw new Error('unavailable'); });
            await render('history');
            expect(logEventMock).toHaveBeenCalledWith('warn', 'site.wasm.background-unavailable');
        });

        it('keeps a failed speculative load out of the page response', async () => {
            ensureCore.mockRejectedValueOnce(new Error('load failure'));
            await render('history');
            const task = vi.mocked(after).mock.calls.find(([work]) => work instanceof Promise)?.[0];
            await expect(task).resolves.toBeUndefined();
            expect(logEventMock).toHaveBeenCalledWith('warn', 'site.wasm.background-failed');
        });

        it('skips signed-out and unauthorized visits', async () => {
            reauthMock.mockResolvedValueOnce('signed-out');
            await render('history');
            verifySiteAccessMock.mockResolvedValueOnce(false);
            await render('smart-shift');
            expect(ensureCore).not.toHaveBeenCalled();
            expect(warmWasmMock).not.toHaveBeenCalled();
        });
    });

    it('checks the signed-in viewer for both setup and direct dashboard visits', async () => {
        const visit = () => SitePage({ params: Promise.resolve({ id: 'setup-new' }), searchParams: Promise.resolve({}) });
        returningMock.mockResolvedValueOnce(true).mockResolvedValueOnce(true).mockRejectedValueOnce(new Error('read failed'));
        loadMock.mockResolvedValueOnce({ status: 'needs-setup', siteId: 'setup-new' });
        expect((await visit()).props).toMatchObject({ returning: true });
        expect(returningMock).toHaveBeenCalledWith('setup-new', 'u1');
        loadMock.mockResolvedValue(readyResult('bill'));
        expect(findByName(await visit(), 'ReturningSetupNotice')).toBeTruthy();
        expect(findByName(await visit(), 'ReturningSetupNotice')).toBeNull();
        expect(logEventMock).toHaveBeenCalledWith('warn', 'site.returning-setup.failed', { action: 'load' });
    });

    it('shares one viewer lookup between returning setup and billing settings', async () => {
        loadMock.mockResolvedValueOnce(readyResult('settings'));
        await SitePage({
            params: Promise.resolve({ id: 'setup-new' }),
            searchParams: Promise.resolve({ view: 'settings', section: 'billing' }),
        });
        expect(returningMock).toHaveBeenCalledWith('setup-new', 'u1');
        expect(timelineMock).toHaveBeenCalledWith('setup-new', 'u1');
        expect(currentUserMock).toHaveBeenCalledTimes(1);
    });

    it.each(['bill', 'smart-shift'])('starts %s forecast work while the connection read is pending', async view => {
        let release!: () => void;
        connectionMock.mockReturnValueOnce(new Promise<void>(resolve => { release = resolve; }));
        loadMock.mockResolvedValueOnce({
            ...readyResult(view === 'bill' ? 'bill' : 'smart-shift'),
            outlook: { points: [], observedThrough: '2026-11-19T00:00:00Z', complete: true, tariffTimeline: [] },
            billingStatus: 'complete',
        });
        const page = SitePage({ params: Promise.resolve({ id: 's1' }), searchParams: Promise.resolve({ view }) });
        try {
            await vi.waitFor(() => expect(getSolarForecastMock).toHaveBeenCalledTimes(1));
            expect(connectionMock).toHaveBeenCalledTimes(1);
        } finally {
            release();
            await page;
        }
    });

    it('a default visit warms Wasm and renders the bill with no Settings or Smart Shift reads', async () => {
        const { tabs, panelName } = await render();
        expect(warmWasmMock).toHaveBeenCalledTimes(1);
        expect(loadMock).toHaveBeenCalledWith('s1', undefined, { view: 'bill' });
        expect(tabs?.props.activeTab).toBe('bill');
        expect(panelName).toBe('EstimatedBillView');
        const { dataSyncer } = await render();
        expect(dataSyncer?.props).toMatchObject({ refreshPage: true });
        expect(memberEmailsMock).not.toHaveBeenCalled();
        expect(timelineMock).not.toHaveBeenCalled();
        expect(currentUserMock).not.toHaveBeenCalled();
        expect(evaluateSmartShiftMock).not.toHaveBeenCalled();
    });

    it('shares a baseline forecast when the Smart Shift weather read rejects', async () => {
        getSolarForecastMock.mockRejectedValueOnce(new Error('cache unavailable'));
        await render('smart-shift');
        const shared = evaluateSmartShiftMock.mock.calls[0][1].solarForecast;
        expect(getEvForecastMock.mock.calls[0][1].solarForecast).toBe(shared);
        await expect(shared).resolves.toEqual({ status: 'none' });
    });

    it('keeps Bill Outlook and the calendar available when the weather read rejects', async () => {
        getSolarForecastMock.mockRejectedValueOnce(new Error('cache unavailable'));
        loadMock.mockResolvedValue({
            ...readyResult('bill'),
            outlook: { points: [], observedThrough: '2026-11-19T00:00:00Z', complete: true, tariffTimeline: [] },
            billingStatus: 'complete',
        });
        await SitePage({ params: Promise.resolve({ id: 's1' }), searchParams: Promise.resolve({}) });
        expect(loadBillOutlookMock).toHaveBeenCalledWith(expect.objectContaining({ solarForecast: null }));
        await expect(getEvForecastMock.mock.calls[0][1].solarForecast).resolves.toEqual({ status: 'none' });
    });

    it('keeps the current bill outlook when the optional EV forecast fails', async () => {
        getEvForecastMock.mockRejectedValueOnce(new Error('calendar unavailable'));
        loadMock.mockResolvedValue({
            ...readyResult('bill'),
            outlook: { points: [], observedThrough: '2026-11-19T00:00:00Z', complete: true, tariffTimeline: [] },
        });
        const tree = await SitePage({ params: Promise.resolve({ id: 's1' }), searchParams: Promise.resolve({}) });
        const panel = findTabs(tree as ReactNode)?.props.children as ReactElement<{
            outlookModel: unknown;
            plannedEvForecast: unknown;
        }>;
        expect(panel.props.outlookModel).toEqual({ siteId: 's1' });
        expect(panel.props.plannedEvForecast).toBeNull();
        expect(getEvForecastMock).toHaveBeenCalledWith('s1', expect.objectContaining({
            memberId: 'u1', syncIfStale: false, includeChargeDetection: false,
        }));
    });

    it('current cycle with outlook loads BillOutlookViewModel without double-reading usage', async () => {
        const forecastIntervals = [{ periodStart: 1000, periodEnd: 4600, powerKw: 2.5 }];
        const forecastAttribution = { label: 'Forecast by Open-Meteo.', url: 'https://open-meteo.com/' };
        getSolarForecastMock.mockResolvedValue({
            status: 'ready',
            intervals: forecastIntervals,
            fetchedAtSec: 1000,
            attribution: forecastAttribution,
        });
        loadMock.mockResolvedValue({
            ...readyResult('bill'),
            outlook: {
                points: [],
                observedThrough: '2026-11-19T00:00:00Z',
                complete: true,
                tariffTimeline: [],
            },
            billingStatus: 'complete',
        });
        const tree = await SitePage({
            params: Promise.resolve({ id: 's1' }),
            searchParams: Promise.resolve({}),
        });
        const tabs = findTabs(tree as ReactNode);
        const panel = tabs?.props.children as ReactElement<{ outlookModel?: unknown }>;
        expect(warmWasmMock).toHaveBeenCalledTimes(1);
        expect(getSolarForecastMock).toHaveBeenCalledTimes(1);
        expect(loadHouseholdPatternMock).not.toHaveBeenCalled();
        expect(loadBillOutlookMock).toHaveBeenCalledWith(
            expect.objectContaining({
                solarForecast: { intervals: forecastIntervals, attribution: forecastAttribution },
                householdPattern: undefined,
            }),
        );
        expect(panel.props.outlookModel).toEqual({ siteId: 's1' });
    });

    it('current cycle with complete outlook shares one household-pattern read between BillOutlookViewModel and EV forecast', async () => {
        loadMock.mockResolvedValue({
            ...readyResult('bill'),
            outlook: {
                points: [{ date: '2026-11-19T00:00:00Z', buckets: [], complete: true, estimatedCost: 10, periods: [] }],
                observedThrough: '2026-11-19T00:00:00Z',
                complete: true,
                tariffTimeline: [{
                    start: '2026-11-19T00:00:00Z',
                    end: '2026-12-01T00:00:00Z',
                    periodKey: 'OFF_PEAK',
                    name: 'Off-Peak',
                    periodName: 'OFF_PEAK',
                    buyRate: 0.15,
                    sellRate: 0.05,
                }],
            },
            billingStatus: 'complete',
        });
        await SitePage({
            params: Promise.resolve({ id: 's1' }),
            searchParams: Promise.resolve({}),
        });
        expect(loadHouseholdPatternMock).toHaveBeenCalledTimes(1);
        expect(readCurrentBillingMock).not.toHaveBeenCalled();
        const evOptions = getEvForecastMock.mock.calls[0][1];
        await evOptions.deps.readBilling('s1', { loadTimingHorizonDays: 11 });
        expect(readCurrentBillingMock).toHaveBeenCalledWith('s1', {
            loadTimingHorizonDays: 11,
            cycleUsage: {
                siteId: 's1', timezone: 'UTC', usage: [], observedThrough: '2026-11-19T00:00:00Z',
                start: new Date('2026-11-01'), end: new Date('2026-12-01'),
            },
        });
        const outlookPattern = loadBillOutlookMock.mock.calls[0][0].householdPattern;
        expect(outlookPattern).toBeInstanceOf(Promise);
        expect(getEvForecastMock.mock.calls[0][1].householdPattern).toBe(outlookPattern);
    });

    it('past cycle (?date=...) skips Wasm warmup, solar forecast, and BillOutlookViewModel', async () => {
        loadMock.mockResolvedValue({
            ...readyResult('bill'),
            isCurrentPeriod: false,
            outlook: null,
        });
        const tree = await SitePage({
            params: Promise.resolve({ id: 's1' }),
            searchParams: Promise.resolve({ date: '2026-10-01' }),
        });
        const tabs = findTabs(tree as ReactNode);
        const panel = tabs?.props.children as ReactElement<{ outlookModel?: unknown }>;
        expect(warmWasmMock).not.toHaveBeenCalled();
        expect(getSolarForecastMock).not.toHaveBeenCalled();
        expect(loadBillOutlookMock).not.toHaveBeenCalled();
        expect(panel.props.outlookModel).toBeNull();
    });

    it('an unknown view falls back to the bill', async () => {
        const { tabs } = await render('nonsense');
        expect(tabs?.props.activeTab).toBe('bill');
        expect(loadMock).toHaveBeenCalledWith('s1', undefined, { view: 'bill' });
    });

    it.each([null, { refresh_token: null }, { refresh_token: 'r', auth_status: 'revoked' },
        { refresh_token: 'r', is_active: false }])('shows saved history without starting Tesla work for %j', async grant => {
        connectionMock.mockResolvedValueOnce(grant);
        const { tree, panelName, panelProps, dataSyncer } = await render('history', undefined, '2026-11-19');
        expect(panelName).toBe('LazyHistoryTab');
        expect(panelProps).toMatchObject({ savedOnly: true, historyAccess: null });
        expect(dataSyncer).toBeNull();
        expect(findByName(tree, 'SolarOnboardingBanner')).toBeNull();
        expect(findByName(tree, 'FullHistoryCard')).toBeNull();
        expect(renderToStaticMarkup(tree)).toContain(encodeURIComponent('/site/s1?view=history&date=2026-11-19'));
    });

    it('keeps the chart available when connection lookup fails without assuming revocation', async () => {
        connectionMock.mockRejectedValueOnce(new Error('lookup failed'));
        const { tree, panelProps, dataSyncer } = await render('history');
        expect(panelProps).toMatchObject({ savedOnly: true });
        expect(dataSyncer).toBeNull();
        expect(renderToStaticMarkup(tree)).not.toContain('Reconnect Tesla');
        expect(logEventMock).toHaveBeenCalledWith('warn', 'site.connection.lookup.failed', { siteId: 's1' });
    });

    it('history renders the lazily loaded chart, disables DataSyncer page refresh, and skips Settings reads', async () => {
        const { tabs, dataSyncer, panelName, panelProps } = await render('history');
        expect(tabs?.props.activeTab).toBe('history');
        expect(panelName).toBe('LazyHistoryTab');
        expect(dataSyncer?.props).toMatchObject({ refreshPage: false });
        expect(panelProps).toMatchObject({ earliestDate: '2023-11-14' });
        expect(memberEmailsMock).not.toHaveBeenCalled();
        expect(timelineMock).not.toHaveBeenCalled();
    });

    it('uses the remembered tab cookie when no ?view= query is present, while explicit ?view= overrides it', async () => {
        jobCookies.pwusage_last_site_tab = 'history';
        const fromCookie = await render();
        expect(fromCookie.tabs?.props.activeTab).toBe('history');
        expect(fromCookie.panelName).toBe('LazyHistoryTab');

        const overridden = await render('bill');
        expect(overridden.tabs?.props.activeTab).toBe('bill');
        expect(overridden.panelName).toBe('EstimatedBillView');
    });

    it('the Settings overview skips section-specific reads', async () => {
        const { panelName, panelProps } = await render('settings');
        expect(panelName).toBe('LazySettingsView');
        expect(panelProps).toMatchObject({ site: { id: 's1', timezone: 'UTC' } });
        expect(panelProps).not.toHaveProperty('site.tariffs');
        expect(panelProps).not.toHaveProperty('site.installed');
        expect(panelProps).toMatchObject({ section: null });
        expect(loadMock).toHaveBeenCalledWith('s1', undefined, { view: 'settings' });
        expect(currentUserMock).not.toHaveBeenCalled();
        expect(installationsMock).not.toHaveBeenCalled();
        expect(memberEmailsMock).not.toHaveBeenCalled();
        expect(timelineMock).not.toHaveBeenCalled();
    });

    it('People reads only member emails', async () => {
        const { panelProps } = await render('settings', 'people');
        expect(panelProps).toMatchObject({ section: 'people', memberEmails: ['a@example.com'] });
        expect(memberEmailsMock).toHaveBeenCalledWith('s1');
        expect(currentUserMock).not.toHaveBeenCalled();
        expect(timelineMock).not.toHaveBeenCalled();
    });

    it('Billing reads its rate plan timeline and skips member emails', async () => {
        const { panelProps } = await render('settings', 'billing');
        expect(panelProps).toMatchObject({ section: 'billing' });
        expect(timelineMock).toHaveBeenCalledWith('s1', 'u1');
        expect(currentUserMock).toHaveBeenCalledTimes(1);
        expect(memberEmailsMock).not.toHaveBeenCalled();
    });

    it.each(['on', 'off'])('only offers Tesla management with account sign-in enabled (%s)', async mode => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', mode);
        try {
            const { panelProps } = await render('settings', 'connections');
            expect(panelProps).toMatchObject({ showTesla: mode === 'on' });
        } finally {
            vi.unstubAllEnvs();
        }
    });

    it('Connections requests token-free TRMNL installations', async () => {
        const { panelProps } = await render('settings', 'connections');
        expect(panelProps).toMatchObject({ section: 'connections' });
        expect(loadMock).toHaveBeenCalledWith('s1', undefined, { view: 'settings' });
        expect(installationsMock).toHaveBeenCalledExactlyOnceWith('s1', { includeTokens: false });
        expect(currentUserMock).toHaveBeenCalledTimes(1);
        expect(memberEmailsMock).not.toHaveBeenCalled();
        expect(timelineMock).not.toHaveBeenCalled();
    });

    it('an unknown settings section opens the overview', async () => {
        const { panelProps } = await render('settings', 'nonsense');
        expect(panelProps).toMatchObject({ section: null });
        expect(memberEmailsMock).not.toHaveBeenCalled();
        expect(timelineMock).not.toHaveBeenCalled();
    });

    it('reports only the normalized tab and timings for the work that ran', async () => {
        const info = vi.spyOn(console, 'info').mockImplementation(() => {});
        try {
            await render('smart-shift');
            await render('private-query-value');
            const events = info.mock.calls.filter(([name]) => name === 'page.completed').map(([, data]) => data);
            const ms = expect.any(Number);
            expect(events).toHaveLength(2);
            expect(events[0]).toMatchObject({
                tab: 'smart-shift', reauthMs: ms, membershipMs: ms, siteDataMs: ms, dashboardMs: ms, connectionMs: ms,
                tabMs: ms, currentBillingMs: ms, smartShiftMs: ms, jobsMs: ms, evForecastMs: ms,
                solarForecastMs: ms, patternMs: ms, memberMs: ms,
            });
            expect(events[0]).not.toHaveProperty('billPricingMs');
            expect(events[1]).toMatchObject({ tab: 'bill', billPricingMs: ms });
            expect(events[1]).not.toHaveProperty('billOutlookMs');
            expect(events[1]).not.toHaveProperty('smartShiftMs');
            expect(JSON.stringify(events)).not.toContain('private-query-value');
        } finally {
            info.mockRestore();
        }
    });

    it('smart-shift warms Wasm, renders LazySmartShiftView, disables DataSyncer page refresh, and skips Bill and Settings queries', async () => {
        const { tabs, dataSyncer, panelName } = await render('smart-shift');
        expect(tabs?.props.activeTab).toBe('smart-shift');
        expect(panelName).toBe('LazySmartShiftView');
        expect(dataSyncer?.props).toMatchObject({ refreshPage: false });
        expect(warmWasmMock).toHaveBeenCalledTimes(1);
        expect(loadMock).toHaveBeenCalledWith('s1', undefined, { view: 'smart-shift' });
        expect(evaluateSmartShiftMock).toHaveBeenCalledTimes(1);
        expect(loadBillOutlookMock).not.toHaveBeenCalled();
        expect(memberEmailsMock).not.toHaveBeenCalled();
        expect(timelineMock).not.toHaveBeenCalled();
    });

    it('smart-shift shares billing, pattern, forecast, and jobs and never blocks SSR on stale calendar syncs', async () => {
        await render('smart-shift');
        expect(readCurrentBillingMock).toHaveBeenCalledTimes(1);
        expect(readCurrentBillingMock).toHaveBeenCalledWith('s1', expect.objectContaining({ loadTimingHorizonDays: 11 }));
        expect(loadHouseholdPatternMock).toHaveBeenCalledTimes(1);
        expect(getSolarForecastMock).toHaveBeenCalledTimes(1);
        expect(listOrSeedJobsMock).toHaveBeenCalledTimes(1);

        const smartShiftOpts = evaluateSmartShiftMock.mock.calls[0][1];
        const evOpts = getEvForecastMock.mock.calls[0][1];
        expect(smartShiftOpts.billing).toBeInstanceOf(Promise);
        expect(evOpts.memberId).toBe('u1');
        expect(evOpts.now).toBe(smartShiftOpts.now);
        expect(evOpts.scheduleBackground).toBe(smartShiftOpts.scheduleBackground);
        expect(evOpts.billing).toBe(smartShiftOpts.billing);
        expect(evOpts.householdPattern).toBe(smartShiftOpts.householdPattern);
        expect(evOpts.solarForecast).toBe(smartShiftOpts.solarForecast);
        expect(evOpts.jobs).toBe(smartShiftOpts.jobs);
        expect(evOpts.allowBlockingSync).toBe(false);
    });

    it("smart-shift passes this browser's job pick cookie to the evaluation", async () => {
        jobCookies[smartShiftJobCookieName('s1')] = 'job b';
        await render('smart-shift');
        expect(evaluateSmartShiftMock).toHaveBeenCalledWith('s1', expect.objectContaining({ jobPick: 'job b' }));
    });

    it('smart-shift passes no pick when the browser has no cookie', async () => {
        await render('smart-shift');
        expect(evaluateSmartShiftMock).toHaveBeenCalledWith('s1', expect.objectContaining({ jobPick: null }));
    });

    it('clamps history earliestDate to fresh_history_start when newer than installed', async () => {
        loadMock.mockResolvedValue({
            ...readyResult('history'),
            site: {
                ...readyResult('history').site,
                fresh_history_start: new Date('2026-03-10T12:00:00Z'),
            },
        });
        const tree = await SitePage({
            params: Promise.resolve({ id: 's1' }),
            searchParams: Promise.resolve({ view: 'history' }),
        });
        const tabs = findTabs(tree as ReactNode);
        const panel = tabs?.props.children as ReactElement | undefined;
        expect(panel?.props).toMatchObject({ earliestDate: '2026-03-10', installed: '2026-03-10' });
    });

    it.each(['claimable', 'assigned'])('loads the %s card in parallel with page data', async status => {
        currentSessionMock.mockResolvedValue({ id: 'u1', sessionVersion: 2 });
        const request = { status, key: 'k'.repeat(64), withdrawKey: '', dismissKey: 'd'.repeat(32) };
        readHomeAdminRequestMock.mockResolvedValue(request);
        loadMock.mockResolvedValue(readyResult('bill'));
        const tree = await SitePage({
            params: Promise.resolve({ id: 's1' }),
            searchParams: Promise.resolve({}),
        });
        const card = findByName(tree as ReactNode, 'HomeAdminRequestCard');
        expect(readHomeAdminRequestMock).toHaveBeenCalledWith('s1', { id: 'u1', sessionVersion: 2 });
        expect(card?.props).toMatchObject({ siteId: 's1', name: 'Home', settings: false, request });
    });
});

describe('site page activity', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        reauthMock.mockResolvedValue(null);
        touchActivityMock.mockResolvedValue(null);
        loadMock.mockResolvedValue(readyResult('bill'));
    });

    it('still renders the dashboard when counting fails', async () => {
        touchActivityMock.mockRejectedValue(new Error('database unavailable'));
        const tree = await SitePage({ params: Promise.resolve({ id: 's1' }), searchParams: Promise.resolve({}) });
        expect(findTabs(tree as ReactNode)).not.toBeNull();
        expect(logEventMock).toHaveBeenCalledWith('warn', 'site.activity.failed', expect.objectContaining({ siteId: 's1' }));
    });

    it('counts a visit only for a signed-in viewer', async () => {
        await SitePage({ params: Promise.resolve({ id: 's1' }), searchParams: Promise.resolve({}) });
        expect(touchActivityMock).toHaveBeenCalledWith('s1');

        touchActivityMock.mockClear();
        await SitePage({ params: Promise.resolve({ id: 's1' }), searchParams: Promise.resolve({ view: 'history' }) });
        expect(touchActivityMock).toHaveBeenCalledTimes(1);

        touchActivityMock.mockClear();
        reauthMock.mockResolvedValue('signed-out');
        await SitePage({ params: Promise.resolve({ id: 's1' }), searchParams: Promise.resolve({}) });
        expect(touchActivityMock).not.toHaveBeenCalled();

        reauthMock.mockResolvedValue(null);
        loadMock.mockResolvedValue({ status: 'unauthorized' });
        await SitePage({ params: Promise.resolve({ id: 's1' }), searchParams: Promise.resolve({}) });
        expect(touchActivityMock).not.toHaveBeenCalled();
    });
});

describe('site page sign-in', () => {
    const pageProps = (query: Record<string, string>) => ({
        params: Promise.resolve({ id: 'abc' }),
        searchParams: Promise.resolve(query),
    });

    beforeEach(() => {
        vi.clearAllMocks();
        reauthMock.mockResolvedValue(null);
    });

    it.each(['signed-out', 'session-expired', 'tesla-reconnect'] as const)(
        'shows the %s sign-in screen before loading site data, keeping the query in the callback',
        async (reason) => {
            reauthMock.mockResolvedValue(reason);
            const tree = await SitePage(pageProps({ view: 'bill', date: '2026-11-01' }));
            expect(reauthMock).toHaveBeenCalledWith({ allowHomeRead: true });
            expect(tree).toMatchObject({
                type: SignInRequired,
                props: { reason, callbackPath: '/site/abc?view=bill&date=2026-11-01' },
            });
            expect(loadMock).not.toHaveBeenCalled();
        },
    );

    it('checks membership during the connection gate and waits for both before loading data', async () => {
        let release!: (allowed: boolean) => void;
        verifySiteAccessMock.mockReturnValueOnce(new Promise<boolean>(resolve => { release = resolve; }));
        let connect!: () => void;
        reauthMock.mockReturnValueOnce(new Promise<null>(resolve => { connect = () => resolve(null); }));
        loadMock.mockResolvedValueOnce(readyResult('bill'));
        const page = SitePage(pageProps({}));
        try {
            await vi.waitFor(() => expect(verifySiteAccessMock).toHaveBeenCalledWith('abc', 'read'));
            expect(reauthMock).toHaveBeenCalledOnce();
            expect(loadMock).not.toHaveBeenCalled();
        } finally {
            connect();
            release(true);
            await page;
        }
        expect(loadMock).toHaveBeenCalledOnce();
    });

    it('renders Access denied for a signed-in viewer without site access', async () => {
        loadMock.mockResolvedValue({ status: 'unauthorized' });
        const html = renderToStaticMarkup(await SitePage(pageProps({})));
        expect(html).toContain('Access denied');
        expect(html).not.toContain('Sign in with Tesla');
    });

    it('shows the shared sign-in screen when the viewer\'s own connection fails after a healthy check', async () => {
        reauthMock.mockResolvedValueOnce(null).mockResolvedValueOnce('tesla-reconnect');
        loadMock.mockResolvedValue({ status: 'auth-failure' });
        const tree = await SitePage(pageProps({ view: 'history' }));
        expect(reauthMock).toHaveBeenCalledTimes(2);
        expect(tree).toMatchObject({
            type: SignInRequired,
            props: { reason: 'tesla-reconnect', callbackPath: '/site/abc?view=history' },
        });
    });

    it('keeps a site-specific connection error, not a relink prompt, for a healthy viewer', async () => {
        loadMock.mockResolvedValue({ status: 'auth-failure' });
        const html = renderToStaticMarkup(await SitePage(pageProps({})));
        expect(html).toContain('Tesla connection unavailable');
        expect(html).toContain('Ask the person who connected it, or the site owner, to sign in and reconnect it.');
        expect(html).not.toContain('Sign in with Tesla');
        expect(html).not.toContain('Reconnect Tesla');
    });
});
