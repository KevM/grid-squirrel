import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SUPPORT_EMAIL, TRANSITION_COPY } from '@/lib/brand';
import PrivacyPage from './page';

describe('/privacy', () => {
    it('explains browser confirmation, Battery Saver delays and offline visibility', () => {
        const html = renderToStaticMarkup(<PrivacyPage />);
        expect(html).toContain('href="/account-delete"');
        expect(html).toContain('iOS app to review the details in your browser');
        expect(html).toContain('reconnect Tesla or wait for confirmation');
        expect(html).toContain('an offline device may still show saved readings');
        expect(html).toContain('check your session online');
    });

    it('distinguishes shared home history from calendars removed with the account', () => {
        const html = renderToStaticMarkup(<PrivacyPage />);
        expect(html).toContain('email addresses of other members');
        expect(html).toContain('keep its history available to the other members');
        expect(html).toContain('delete it for everyone');
        expect(html).toContain('calendars you added and their upcoming trips, even when other members keep the home');
        expect(html).toContain('does not delete events from your original calendar');
    });

    it('describes copies that can outlast account deletion', () => {
        const html = renderToStaticMarkup(<PrivacyPage />);
        expect(html).toContain('Archived history for deleted homes can take longer to remove');
        expect(html).toContain('older backups require manual removal');
        expect(html).not.toContain('until their normal expiration');
        expect(html).toContain('Development copies can include account email addresses and energy history');
        expect(html).toContain('Axiom');
        expect(html).toContain('cannot erase copies another app already received');
        expect(html).toContain('does not remove Grid Squirrel from your Tesla account');
    });

    it('tells people Tesla lists the app under its earlier name', () => {
        const html = renderToStaticMarkup(<PrivacyPage />);
        expect(html).toContain(TRANSITION_COPY.teslaAppListing);
    });

    it('names Resend and the unsubscribe terms', () => {
        const html = renderToStaticMarkup(<PrivacyPage />);
        expect(html).toContain('Resend');
        expect(html).toContain('unsubscribe');
    });

    it('gives the Grid Squirrel support address', () => {
        const html = renderToStaticMarkup(<PrivacyPage />);
        expect(SUPPORT_EMAIL).toBe('support@gridsquirrel.app');
        expect(html).toContain(`mailto:${SUPPORT_EMAIL}`);
        expect(html).not.toContain('@fm.rodeo');
    });
});
