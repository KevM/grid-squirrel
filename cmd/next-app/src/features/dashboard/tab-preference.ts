import { isSiteTabId, LAST_SITE_TAB_COOKIE, type SiteTabId } from './domain/site-tabs';

const ONE_YEAR_SECONDS = 31536000;

/** Client only: remember the browser's last selected tab in a cookie for first-pass SSR. Never throws. */
function rememberSiteTabCookie(tab: SiteTabId): void {
    try {
        const secure = typeof location !== 'undefined' && location.protocol === 'https:' ? '; Secure' : '';
        document.cookie = `${LAST_SITE_TAB_COOKIE}=${tab}; Path=/; Max-Age=${ONE_YEAR_SECONDS}; SameSite=Lax${secure}`;
    } catch {
        // Cookies blocked: localStorage fallback still applies.
    }
}

export function readLastTab(): SiteTabId | null {
    try {
        const value = localStorage.getItem(LAST_SITE_TAB_COOKIE);
        return isSiteTabId(value) ? value : null;
    } catch {
        return null;
    }
}

export function rememberTab(tab: SiteTabId) {
    rememberSiteTabCookie(tab);
    try {
        localStorage.setItem(LAST_SITE_TAB_COOKIE, tab);
    } catch {
        // Private windows can refuse storage; the cookie still persists.
    }
}
