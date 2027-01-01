/** The tabs of `/site/[id]`. The selected one decides which reads and client code the page loads. */
export const SITE_TAB_IDS = ['history', 'bill', 'smart-shift', 'settings'] as const;
export type SiteTabId = typeof SITE_TAB_IDS[number];

/** Estimated Bill is the default; anything unknown falls back to it. */
export const DEFAULT_SITE_TAB: SiteTabId = 'bill';

/** Cookie name that remembers the browser's last selected tab so SSR renders it on the first pass. */
export const LAST_SITE_TAB_COOKIE = 'pwusage_last_site_tab';

export function isSiteTabId(value: unknown): value is SiteTabId {
    return typeof value === 'string' && (SITE_TAB_IDS as readonly string[]).includes(value);
}

export function parseSiteTab(view: string | null | undefined): SiteTabId {
    return isSiteTabId(view) ? view : DEFAULT_SITE_TAB;
}

export function siteTabHref(pathname: string, query: string, tab: SiteTabId) {
    const params = new URLSearchParams(query);
    params.set('view', tab);
    return `${pathname}?${params}`;
}
