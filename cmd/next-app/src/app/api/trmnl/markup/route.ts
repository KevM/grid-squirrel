import { countActivityDay } from '@/features/full-history/server/site-activity';
import { isPaused, pausedResponse } from '@/lib/emergency-controls';
import { isRefreshLeaseActive, requiresTeslaReconnect } from '@/lib/tesla-refresh-outcome';
import { accountFingerprint, errorFields, logEvent, observeRoute, setLogContext } from '@/lib/observability';
import { accountsSignInEnabled } from '@/lib/accounts/accounts-flag';
import { after, NextResponse } from 'next/server';
import { SiteRepo } from '@/lib/site-repo';
import { siteMembershipEnabled } from '@/lib/site-membership-flag';
import type { EnergySiteLiveStatus } from '@/lib/tesla-fleet-contract';
import { refreshTodayData, refreshLiveStatus } from '@/lib/today-refresh';
import { verifySiteAccess } from '@/lib/auth-checks';
import { withRequestContext } from '@/lib/request-context';
import { TrmnlRenderer } from '@/features/trmnl/presentation/renderer';
import { buildTrmnlPreviewDocument } from '@/features/trmnl/presentation/trmnl-preview-document';
import {
    DEFAULT_TRMNL_COMPONENT_CONFIG,
    extractTrmnlCarouselIndex,
    extractTrmnlComponentScreens,
    normalizeTrmnlComponentConfig
} from '@/features/trmnl/domain/trmnl-component-config';
import { TrmnlInstallationRepo } from '@/features/trmnl/server/trmnl-installation-repo';
import { loadDisplay } from '@/features/trmnl/server/load-display';
import { buildDisplay } from '@/features/trmnl/server/build-display';
import { recoveryMarkup } from '@/features/trmnl/server/recovery-markup';
import { displayFreshness, liveCache, TRMNL_POLL_INTERVAL_MS } from '@/features/trmnl/domain/display-freshness';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const noCache = {
    'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
    'Pragma': 'no-cache',
    'Expires': '0',
    'Surrogate-Control': 'no-store',
};
const TESLA_REFRESH_MIN_INTERVAL_MS = 14 * 60 * 1000;

async function handleGET(request: Request) {
    if (await isPaused('trmnl_paused')) return pausedResponse();
    return withRequestContext(async () => {
        const routeStart = Date.now();
        try {
            return await renderRequest(request, routeStart);
        } catch (error) {
            logEvent('error', 'trmnl.markup.failed', errorFields(error));
            return NextResponse.json({ error: 'Unable to render TRMNL.' }, { status: 500 });
        }
    });
}

async function renderRequest(request: Request, routeStart: number) {
    const { searchParams } = new URL(request.url);
    const uuid = searchParams.get('uuid');
    const siteIdParam = searchParams.get('site_id');
    const componentConfigParam = searchParams.get('component_config');

    let verifiedInstaller = false;
    let site: import('@/lib/db').SiteWithTariffs | null = null;
    const siteRepo = new SiteRepo();
    let componentConfig = { ...DEFAULT_TRMNL_COMPONENT_CONFIG };

    if (componentConfigParam) {
        if (!siteIdParam || uuid) {
            return NextResponse.json({ error: 'component_config override requires site_id preview mode' }, { status: 400 });
        }
        try {
            componentConfig = normalizeTrmnlComponentConfig(JSON.parse(componentConfigParam));
        } catch {
            return NextResponse.json({ error: 'Invalid component_config payload' }, { status: 400 });
        }
    }

    if (uuid) {
        const deviceToken = /^Bearer (\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1];
        const result = deviceToken
            ? await new TrmnlInstallationRepo().findByUuidWithSite(uuid, { includeTokens: true, deviceToken })
            : undefined;
        if (!result) {
            logEvent('warn', 'trmnl.markup.unauthorized');
            return await getQrResponse(request, 'Setup Required', 'Scan to Configure', '/trmnl/recover');
        }

        verifiedInstaller = result.installerEmailVerified === true;
        const installation = result.installation;
        site = result.site;

        // Screens stay paused until the installing account confirms its email (accounts switch on only).
        if (accountsSignInEnabled() && result.installerEmailVerified === false) {
            logEvent('info', 'trmnl.markup.email-paused', { installation: accountFingerprint(String(installation.id)) });
            return await getQrResponse(request, 'Confirm your email', 'Scan to confirm', '/account');
        }

        const screens = extractTrmnlComponentScreens(installation.json);
        const currentIndex = extractTrmnlCarouselIndex(installation.json, screens.length);

        componentConfig = screens[currentIndex].componentConfig;

        const nextIndex = screens.length > 1 ? (currentIndex + 1) % screens.length : 0;
        if (installation.id && nextIndex !== currentIndex) {
            const trmnlInstallationRepo = new TrmnlInstallationRepo();
            const installationId = installation.id;
            after(async () => {
                try {
                    await trmnlInstallationRepo.updateCarouselIndex(installationId, nextIndex);
                } catch (error) {
                    logEvent('warn', 'trmnl.markup.carousel-failed', errorFields(error));
                }
            });
        }
    } else if (siteIdParam) {
        if (!(await verifySiteAccess(siteIdParam))) {
            return NextResponse.json({ error: 'Unauthorized preview' }, { status: 401 });
        }
        site = await siteRepo.getSite(siteIdParam, { includeTokens: true }) || null;
    } else {
        return NextResponse.json({ error: 'Missing uuid or site_id parameter' }, { status: 400 });
    }

    if (!site) {
        return NextResponse.json({ error: 'Site not found' }, { status: 404 });
    }

    setLogContext({ siteId: site.id });

    // A broken connection with a healthy member behind it is not a reconnect: move it, then reload.
    if ((requiresTeslaReconnect(site) || (uuid && !site.refresh_token)) && siteMembershipEnabled() && await siteRepo.repairConnection(site.id)) {
        site = await siteRepo.getSite(site.id, { includeTokens: true }) || site;
    }
    const reconnectRequired = requiresTeslaReconnect(site) || (!!uuid && !site.refresh_token);

    const now = new Date();
    const hasTeslaTokens = !!site.refresh_token && !reconnectRequired && !isRefreshLeaseActive(site);
    const data = await loadDisplay(site, siteRepo, now, componentConfig.showEnergyChart, after);
    const { tz, latestData, todayRaw, billing, solarForecast, liveState, dbLatestMs, dbCycleMs, dbTodayMs } = data;

    const liveSource = liveState ?? site;
    const nowMs = Date.now();
    const { liveStatus, lastLiveRefreshAt } = liveCache(
        liveSource.live_status_cache as EnergySiteLiveStatus | undefined, liveSource.last_live_refresh_at, nowMs,
    );
    const hasCachedLiveStatus = Boolean(liveStatus);
    let fetchStatus = 'skipped';
    const backgroundStatus = hasTeslaTokens ? 'started' : 'skipped';

    // --- TESLA REFRESH (lifecycle-bound background) ---
    if (hasTeslaTokens) {
        const siteId = site.id;
        fetchStatus = hasCachedLiveStatus ? 'cached+refreshing' : 'refreshing';

        after(async () => {
            try {
                await Promise.all([
                    refreshTodayData(siteId, { minIntervalMs: TESLA_REFRESH_MIN_INTERVAL_MS, timeoutMs: 8000 }),
                    refreshLiveStatus(siteId, { cacheTtlMs: TESLA_REFRESH_MIN_INTERVAL_MS, timeoutMs: 3000 }),
                ]);
            } catch (error) {
                logEvent('error', 'trmnl.background-refresh.failed', errorFields(error));
            }
        });
    } else if (hasCachedLiveStatus) {
        fetchStatus = 'cached';
    }

    const { reading, ageMinutes: dataAgeMinutes, delayed } = displayFreshness(latestData?.timestamp, todayRaw, nowMs);
    // Schedule refresh before returning recovery markup, so delayed displays can recover.
    if (uuid && (reconnectRequired || delayed)) {
        const reason = reconnectRequired ? 'reconnect' : reading ? 'delayed' : 'waiting';
        const lastReading = reading?.toLocaleString('en-US', {
            timeZone: tz, month: 'short', day: 'numeric', year: 'numeric',
            hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
        });
        const response = await getQrResponse(request,
            reconnectRequired ? 'Updates paused' : reading ? 'Readings delayed' : 'Waiting for readings',
            reconnectRequired ? 'Scan to reconnect Tesla' : 'Scan to check Tesla',
            accountsSignInEnabled() ? '/account' : '/login',
            lastReading);
        response.headers.set('X-Data-Age-Minutes', dataAgeMinutes);
        response.headers.set('X-Tesla-Connection', reconnectRequired ? 'reconnect-required' : 'connected');
        response.headers.set('X-Debug-Live-Status', fetchStatus);
        logEvent('info', 'trmnl.markup.readings-paused', { reason });
        return response;
    }

    const { renderCtx, aggregationMs, liveStatusAgeMs, isSocStale, batterySoc } = buildDisplay(
        site, componentConfig, data, { nowMs, reconnectRequired, liveStatus, lastLiveRefreshAt },
    );
    const layoutStart = Date.now();
    const markupFull = TrmnlRenderer.renderFull(renderCtx);
    const markupHalfVertical = TrmnlRenderer.renderHalfVertical(renderCtx);
    const markupHalfHorizontal = TrmnlRenderer.renderHalfHorizontal(renderCtx);
    const markupQuadrant = TrmnlRenderer.renderQuadrant(renderCtx);
    const renderMs = Date.now() - layoutStart;

    const totalMs = Date.now() - routeStart;

    const socAgeMinutes = liveStatusAgeMs !== null
        ? (liveStatusAgeMs / 60000).toFixed(1)
        : 'none';
    const socAgeHeader = isSocStale ? `stale:${socAgeMinutes}` : socAgeMinutes;
    const componentDebug = [
        `lg:${componentConfig.showLiveGrid ? 1 : 0}`,
        `lso:${componentConfig.showLiveSolar ? 1 : 0}`,
        `lb:${componentConfig.showLiveBattery ? 1 : 0}`,
        `ec:${componentConfig.showEnergyChart ? 1 : 0}`,
        `soc:${componentConfig.showBatterySoc ? 1 : 0}`,
        `bill:${componentConfig.showEstimatedBill ? 1 : 0}`,
        `lt:${componentConfig.showLoadTiming ? 1 : 0}`,
        `mode:${componentConfig.batterySocMode}`
    ].join(',');

    const serverTiming = [
        `db_latest;dur=${dbLatestMs.toFixed(1)}`,
        `db_cycle;dur=${dbCycleMs.toFixed(1)}`,
        `db_today;dur=${dbTodayMs.toFixed(1)}`,
        `aggregate;dur=${aggregationMs.toFixed(1)}`,
        `render;dur=${renderMs.toFixed(1)}`,
        `total;dur=${totalMs.toFixed(1)}`,
        'live_inline;dur=0.0;desc="disabled"',
        `live_cache;desc="${hasCachedLiveStatus ? 'hit' : 'miss'}"`,
        `tesla_bg;desc="${backgroundStatus}"`,
        `trmnl_poll;dur=${TRMNL_POLL_INTERVAL_MS}`
    ].join(', ');

    const response = NextResponse.json({
        markup: markupFull,
        markup_half_vertical: markupHalfVertical,
        markup_half_horizontal: markupHalfHorizontal,
        markup_quadrant: markupQuadrant,
        // Site preview only (the iOS app renders this in a web view); device polls do not need it.
        ...(siteIdParam && !uuid ? { document: buildTrmnlPreviewDocument(markupFull) } : {})
    }, {
        headers: {
            ...noCache,
            'Server-Timing': serverTiming,
            'X-Debug-Live-Status': fetchStatus,
            'X-Debug-Battery-SOC': batterySoc !== null ? String(batterySoc) : 'null',
            'X-Tesla-Connection': reconnectRequired ? 'reconnect-required' : 'connected',
            'X-Billing-Status': billing.status,
            'X-Data-Age-Minutes': dataAgeMinutes,
            'X-SOC-Age-Minutes': socAgeHeader,
            'X-Solar-Forecast': solarForecast ? 'ready' : (componentConfig.showEnergyChart ? 'unavailable' : 'disabled'),
            'X-Component-Config': componentDebug
        }
    });

    // Only a successfully rendered device dashboard reaches this point.
    // Verification is required even when the sign-in switch is off.
    if (verifiedInstaller && site.timezone) {
        const { id, timezone } = site;
        after(() => countActivityDay(id, now, timezone));
    }
    return response;
}

async function handlePOST(request: Request) {
    if (await isPaused('trmnl_paused')) return pausedResponse();
    return withRequestContext(async () => {
        let uuid = new URL(request.url).searchParams.get('uuid');

        if (!uuid) {
            try {
                const clone = request.clone();
                const contentType = request.headers.get('content-type') || '';
                if (contentType.includes('application/json')) {
                    const body = await clone.json();
                    uuid = body.uuid || body.user_uuid;
                } else if (contentType.includes('application/x-www-form-urlencoded') || contentType.includes('multipart/form-data')) {
                    const formData = await clone.formData();
                    uuid = (formData.get('uuid') || formData.get('user_uuid')) as string;
                }
            } catch {
                logEvent('warn', 'trmnl.markup.invalid-body');
            }
        }

        if (uuid) {
            const url = new URL(request.url);
            url.searchParams.set('uuid', uuid);
            return GET(new Request(url.toString(), request));
        }

        return NextResponse.json({ error: 'Missing uuid parameter' }, { status: 400 });
    });
}

async function getQrResponse(request: Request, title: string, label: string, targetPath: '/account' | '/trmnl/recover' | '/login', lastReading?: string) {
    const baseUrl = process.env.NEXT_PUBLIC_APP_URL || (() => {
        const host = request.headers.get('host') || 'localhost:3000';
        const protocol = host.includes('localhost') ? 'http' : 'https';
        return `${protocol}://${host}`;
    })();
    return NextResponse.json(await recoveryMarkup(baseUrl, title, label, targetPath, lastReading), { headers: noCache });
}

export const GET = observeRoute('/api/trmnl/markup', handleGET);

export const POST = observeRoute('/api/trmnl/markup', handlePOST);
