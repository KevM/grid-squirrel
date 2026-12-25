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

    it('describes passkey records without implying we receive biometrics', () => {
        const html = renderToStaticMarkup(<PrivacyPage />);
        expect(html).toContain('sign in to Grid Squirrel with an emailed link or code');
        expect(html).toContain('sign in to Tesla on Tesla’s website');
        expect(html).toContain('identifier and public key');
        expect(html).toContain('use counter, creation and last-use dates');
        expect(html).toContain('supported ways to connect and whether it’s backed up');
        expect(html).toContain('don’t receive the private key');
    });

    it('separates shared setup, search providers, local forecasts and server analysis', () => {
        const html = renderToStaticMarkup(<PrivacyPage />);
        expect(html).toContain('search with Apple Maps or drop a pin');
        expect(html).toContain('Open-Meteo receives your place searches');
        expect(html).toContain('two decimal places');
        expect(html).toContain('including the location and panel layout');
        expect(html).toContain('estimate solar production on your device');
        expect(html).toContain('Our server calculates Solar Health and Savings');
        expect(html).toContain('Both the app and our server request weather from Open-Meteo');
    });

    it('explains what can outlast a trip and how to remove ignored places', () => {
        const html = renderToStaticMarkup(<PrivacyPage />);
        expect(html.includes('Other members of this home can see your departure time, vehicle and estimated energy use. Appointment details stay private.')).toBe(true);
        expect(html.includes('trip titles')).toBe(false);
        expect(html).toContain('directions between stops');
        expect(html).toContain('Details can remain if processing is delayed');
        expect(html).toContain('expected return time');
        expect(html).toContain('code derived from the address can remain');
        expect(html).toContain('Stop Ignoring');
    });

    it('distinguishes offline visibility from erasure and describes system displays', () => {
        const html = renderToStaticMarkup(<PrivacyPage />);
        expect(html).toContain('up to seven days from the last successful check');
        expect(html).toContain('app hides home data');
        expect(html).toContain('Saved home data stays on your device after offline access expires');
        expect(html).toContain('Cleanup can fail');
        expect(html).toContain('request updates independently');
        expect(html).toContain('Widget requests can leave your home’s identifier in our service logs');
        expect(html).toContain('push address for that activity');
        expect(html).toContain('Apple Push Notification service');
        expect(html).toContain('EV charging reminders on your device');
        expect(html).toContain('Lock Screen');
    });

    it('distinguishes shared home history from calendars removed with the account', () => {
        const html = renderToStaticMarkup(<PrivacyPage />);
        expect(html).toContain('masked email addresses of other members');
        expect(html).toContain('Other members keep the home and its history');
        expect(html).not.toContain('delete it for everyone');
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
        expect(html).toContain('contact list at Resend');
        expect(html).toContain('unsubscribe');
    });

    it('gives the Grid Squirrel support address', () => {
        const html = renderToStaticMarkup(<PrivacyPage />);
        expect(html).toContain('If you email support, we receive your email address');
        expect(html).not.toContain('preview a support report');
        expect(SUPPORT_EMAIL).toBe('support@gridsquirrel.app');
        expect(html).toContain(`mailto:${SUPPORT_EMAIL}`);
        expect(html).not.toContain('@fm.rodeo');
    });
});
