import { expect, it } from 'vitest';
import { SITE_SETTINGS_SECTIONS, parseSiteSettingsSection, siteSettingsHref } from './site-settings';

it('names the billing section Utility and keeps its existing link', () => {
    expect(SITE_SETTINGS_SECTIONS.find(section => section.id === 'billing')).toEqual({
        id: 'billing', title: 'Utility', description: 'Billing cycle and rate plans',
    });
    expect(parseSiteSettingsSection('billing')).toBe('billing');
    expect(siteSettingsHref('home', 'billing')).toBe('/site/home?view=settings&section=billing');
});
