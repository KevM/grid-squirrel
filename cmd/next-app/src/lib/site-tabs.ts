/** The tabs of `/site/[id]`. The selected one decides which reads and client code the page loads. */
export type SiteTabId = 'history' | 'bill' | 'smart-shift' | 'settings';

export const SITE_TAB_IDS: readonly SiteTabId[] = ['history', 'bill', 'smart-shift', 'settings'];

/** Estimated Bill is the default; anything unknown falls back to it. */
export const DEFAULT_SITE_TAB: SiteTabId = 'bill';

/** Cookie name that remembers the browser's last selected tab so SSR renders it on the first pass. */
export const LAST_SITE_TAB_COOKIE = 'pwusage_last_site_tab';

const ONE_YEAR_SECONDS = 31536000;

export function isSiteTabId(value: unknown): value is SiteTabId {
    return typeof value === 'string' && (SITE_TAB_IDS as readonly string[]).includes(value);
}

export function parseSiteTab(view: string | null | undefined): SiteTabId {
    return isSiteTabId(view) ? view : DEFAULT_SITE_TAB;
}

/** Client only: remember the browser's last selected tab in a cookie for first-pass SSR. Never throws. */
export function rememberSiteTabCookie(tab: SiteTabId): void {
    try {
        const secure = typeof location !== 'undefined' && location.protocol === 'https:' ? '; Secure' : '';
        document.cookie = `${LAST_SITE_TAB_COOKIE}=${tab}; Path=/; Max-Age=${ONE_YEAR_SECONDS}; SameSite=Lax${secure}`;
    } catch {
        // Cookies blocked: localStorage fallback still applies.
    }
}
