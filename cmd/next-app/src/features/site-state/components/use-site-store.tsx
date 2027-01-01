'use client';

import { Suspense, use, useEffect, useMemo, useSyncExternalStore, type ReactNode } from 'react';
import { isValidSiteId } from '../site-live-data-client';
import { buildSparklines, deriveActiveTariffLabel, deriveLoadHeadroom } from '../domain/derive';
import type { SiteLiveView } from '../contracts/live-header';
import { EMPTY_SITE_LIVE_VIEW } from '../presentation/site-live-view';
import { getSiteStore, type SiteStore, type SiteStoreInitialData, type SiteStoreState } from '../site-store';

const noopSubscribe = () => () => {};
const nullSnapshot = () => null;

function browserStore(siteId: string): SiteStore | null {
    return typeof window === 'undefined' || !isValidSiteId(siteId) ? null : getSiteStore(siteId);
}

function SiteStoreHydrator({ siteId, initial }: { siteId: string; initial: Promise<SiteStoreInitialData | null> }) {
    const data = use(initial);
    useEffect(() => {
        const store = browserStore(siteId);
        // Nothing to hydrate (no access, no site, a failed read): let held
        // today refreshes go now rather than after the wait times out.
        if (data) store?.hydrate(data);
        else store?.endHydrationWait();
    }, [siteId, data]);
    return null;
}

/**
 * Hydrates the shared SiteStore from the `/site/[id]` layout's server read.
 * Children render at once; the data streams in and hydrates the store when
 * it arrives (the global header, outside the layout, shares the same store).
 */
export function SiteStoreProvider({ siteId, initial, children }: {
    siteId: string;
    initial: Promise<SiteStoreInitialData | null>;
    children: ReactNode;
}) {
    return (
        <>
            {children}
            <Suspense fallback={null}>
                <SiteStoreHydrator siteId={siteId} initial={initial} />
            </Suspense>
        </>
    );
}

/**
 * The SiteStore's state for `siteId` (null during server render and
 * hydration). `poll` keeps power and today fresh while the component is
 * mounted and the tab is visible.
 */
export function useSiteStoreState(
    siteId: string,
    options: { poll?: boolean; billSummary?: boolean } = {},
): SiteStoreState | null {
    const store = browserStore(siteId);
    const state = useSyncExternalStore(
        store ? store.subscribe : noopSubscribe,
        store ? store.getState : nullSnapshot,
        nullSnapshot,
    );
    const poll = options.poll ?? false;
    const billSummary = options.billSummary ?? false;
    useEffect(() => {
        if (!store || !poll) return undefined;
        return store.retain({ billSummary });
    }, [store, poll, billSummary]);
    return state;
}

/** The live header projection: power, sparklines, headroom and active tariff. */
export function useSiteLiveView(siteId: string, options: { poll?: boolean } = {}): SiteLiveView {
    const state = useSiteStoreState(siteId, options);
    const yesterday = state?.yesterday ?? null;
    const today = state?.today ?? null;
    const power = state?.power ?? null;
    const tariffs = state?.tariffs ?? null;
    const timeZone = state?.site?.timezone ?? null;
    const priorCycle = state?.priorCycle ?? null;
    const updatedAt = state?.updatedAt ?? 0;
    const powerSettled = state?.powerSettled ?? false;
    const connectionRequired = state?.connectionRequired ?? false;
    // Bucket to the minute so rapid non-data store updates (e.g. hydration + powerSettled +
    // billSummary arriving within seconds) reuse the same derived sparklines and headroom.
    const updatedMinute = Math.floor(updatedAt / 60_000);

    const { series, scales } = useMemo(() => {
        if (!state) return { series: EMPTY_SITE_LIVE_VIEW.sparklines, scales: EMPTY_SITE_LIVE_VIEW.sparklineScales };
        return buildSparklines([yesterday, today], power, new Date(updatedAt));
        // eslint-disable-next-line react-hooks/exhaustive-deps -- bucketed by updatedMinute + data inputs
    }, [Boolean(state), yesterday, today, power, updatedMinute]);

    const { loadHeadroom, activeTariff } = useMemo(() => {
        if (!tariffs) return { loadHeadroom: null, activeTariff: 'Unknown' };
        const now = new Date(updatedAt);
        let headroom = null;
        try {
            headroom = deriveLoadHeadroom({ tariffs, timeZone, today, priorCycle, now });
        } catch (error) {
            console.warn('[site-store] headroom unavailable:', error);
        }
        return {
            loadHeadroom: headroom,
            activeTariff: deriveActiveTariffLabel(tariffs, timeZone, now),
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps -- only recompute when tariff/day inputs or the minute move
    }, [tariffs, timeZone, today, priorCycle, updatedMinute]);

    return useMemo(() => {
        if (!state) return EMPTY_SITE_LIVE_VIEW;
        return {
            status: power ? 'ready' : powerSettled ? 'unavailable' : 'loading',
            power,
            sparklines: series,
            sparklineScales: scales,
            loadHeadroom,
            activeTariff,
            connectionRequired,
        };
    }, [state, power, powerSettled, series, scales, loadHeadroom, activeTariff, connectionRequired]);
}
