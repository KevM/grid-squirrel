// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { LAST_SITE_TAB_COOKIE, siteTabHref } from './domain/site-tabs';
import { readLastTab, rememberTab } from './tab-preference';

afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
    document.cookie = LAST_SITE_TAB_COOKIE + '=; Path=/; Max-Age=0';
});

it('preserves the date and section while replacing duplicate tab parameters', () => {
    expect(siteTabHref('/site/1', 'date=2026-12-01&view=bill&view=history&section=people', 'settings'))
        .toBe('/site/1?date=2026-12-01&view=settings&section=people');
});

it('ignores unknown legacy values and remembers valid tabs in both stores', () => {
    localStorage.setItem(LAST_SITE_TAB_COOKIE, 'invalid');
    expect(readLastTab()).toBeNull();
    rememberTab('smart-shift');
    expect(readLastTab()).toBe('smart-shift');
    expect(document.cookie).toContain(LAST_SITE_TAB_COOKIE + '=smart-shift');
});

it('keeps the server preference when browser storage is unavailable', () => {
    vi.stubGlobal('localStorage', undefined);
    rememberTab('history');
    expect(readLastTab()).toBeNull();
    expect(document.cookie).toContain(LAST_SITE_TAB_COOKIE + '=history');
});
