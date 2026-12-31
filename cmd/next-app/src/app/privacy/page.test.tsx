import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SUPPORT_EMAIL, TRANSITION_COPY } from '@/lib/brand';
import PrivacyPage from './page';

describe('/privacy', () => {
    it('opens with a short summary, including how to delete an account', () => {
        const html = renderToStaticMarkup(<PrivacyPage />);
        const summary = html.slice(0, html.indexOf('What we collect<'));
        expect(summary).toContain('The short version');
        expect(summary).toContain('We don’t sell your personal data');
        expect(summary).toMatch(/You can <a[^>]*href="\/account-delete"[^>]*>delete your account<\/a> at any time/);
        expect(summary).toContain('Effective December 29, 2026');
        expect(html).not.toContain('under review');
    });

    it.each(['Tesla', 'Vercel', 'Supabase', 'Cloudflare', 'Axiom', 'Resend', 'Apple', 'Open-Meteo', 'Zippopotam.us', 'Your calendar provider', 'TRMNL', 'Fastmail'])(
        'says what %s receives',
        name => {
            const html = renderToStaticMarkup(<PrivacyPage />);
            expect(html).toMatch(new RegExp(`<dt[^>]*>${name.replace('.', '\\.')}</dt><dd[^>]*>[^<]{20,}`));
        },
    );

    it('covers names, technical logs, cookies and items people enter', () => {
        const html = renderToStaticMarkup(<PrivacyPage />);
        expect(html).toContain('We save your name from Tesla');
        expect(html).toContain('don’t save a copy of the photo');
        expect(html).toContain('scrambled form of your IP address');
        expect(html).toContain('We don’t use advertising or analytics cookies');
        expect(html).toContain('what you paid for solar and Powerwall');
        expect(html).toContain('We encrypt the Tesla access tokens');
    });

    it('covers rights, storage location and regulators for each launch region', () => {
        const html = renderToStaticMarkup(<PrivacyPage />);
        expect(html).toContain('ask us for a copy of your personal data');
        expect(html).toContain('We aim to answer within 30 days');
        expect(html).toContain('Our server and main database are in the United States');
        expect(html).toContain('state’s attorney general');
        expect(html).toContain('href="https://www.priv.gc.ca/"');
        expect(html).toContain('href="https://www.oaic.gov.au/"');
        expect(html).toContain('anyone under 13');
    });

    it('tells members what the rest of the home can see', () => {
        const html = renderToStaticMarkup(<PrivacyPage />);
        expect(html).toContain('your name and a masked version of your email address');
        expect(html).toContain('names of the apps and services you’ve connected');
    });

    it('presents retention limits as targets, not guarantees', () => {
        const html = renderToStaticMarkup(<PrivacyPage />);
        expect(html).toContain('We aim to finish within seven days');
        expect(html).toContain('These are our targets, and some still depend on manual cleanup');
        expect(html).toContain('Database backups: 90 days. This limit isn’t automatic yet');
        // Inactivity expiry is not built, so the policy must not mention its periods.
        expect(html).not.toMatch(/\b(12|six) months\b/);
        expect(html).toContain('We don’t currently delete accounts or homes for being inactive');
    });

    it('explains browser confirmation, Battery Saver delays and offline visibility', () => {
        const html = renderToStaticMarkup(<PrivacyPage />);
        expect(html).toContain('href="/account-delete"');
        expect(html).toContain('choose Delete account in the iOS app');
        expect(html).toContain('review the details in your browser');
        expect(html).toContain('reconnect Tesla or wait for confirmation');
        expect(html).toContain('an offline device may still show saved readings');
        expect(html).toContain('check your session online');
    });

    it('describes passkey records without implying we receive biometrics', () => {
        const html = renderToStaticMarkup(<PrivacyPage />);
        expect(html).toContain('sign in to Grid Squirrel with an emailed link or code');
        expect(html).toContain('sign in to Tesla on Tesla’s website');
        expect(html).toContain('an identifier and public key');
        expect(html).toContain('a use counter, the dates you created and last used it');
        expect(html).toContain('the ways it can connect and whether it’s backed up');
        expect(html).toContain('don’t receive the private key');
    });

    it('separates shared setup, search providers, local forecasts and server analysis', () => {
        const html = renderToStaticMarkup(<PrivacyPage />);
        expect(html).toContain('search with Apple Maps or drop a pin');
        expect(html).toContain('Open-Meteo receives your place searches');
        expect(html).toContain('two decimal places');
        expect(html).toContain('suggest your country from that location, without sending it to a map service');
        expect(html).toContain('including the location and panel layout');
        expect(html).toContain('estimate solar production on your device');
        expect(html).toContain('Our server calculates Solar Health and Savings');
        expect(html).toContain('The app and our server both request weather from Open-Meteo');
    });

    it('explains what can outlast a trip and how to remove ignored places', () => {
        const html = renderToStaticMarkup(<PrivacyPage />);
        expect(html.includes('Other members of this home can see your departure time, vehicle and estimated energy use. Appointment details stay private.')).toBe(true);
        expect(html.includes('trip titles')).toBe(false);
        expect(html).toContain('directions between stops');
        expect(html).toContain('Details can remain if processing is delayed');
        expect(html).toContain('expected return time');
        expect(html).toContain('tags that matched your cars at the last successful sync');
        expect(html).toContain('code made from the address stay after you remove a calendar');
        expect(html).toContain('Deleting your account removes the places you ignored');
        expect(html).toContain('Stop Ignoring');
    });

    it('distinguishes offline visibility from erasure and describes system displays', () => {
        const html = renderToStaticMarkup(<PrivacyPage />);
        expect(html).toContain('up to seven days from the last successful check');
        expect(html).toContain('app hides home data');
        expect(html).toContain('Saved home data stays on your device after offline access expires');
        expect(html).toContain('Cleanup can fail');
        expect(html).toContain('request updates independently');
        expect(html).toContain('can leave your home’s identifier in our service logs');
        expect(html).toContain('push address Apple needs to update it');
        expect(html).toContain('Apple Push Notification service');
        expect(html).toContain('EV charging reminders on your device');
        expect(html).toContain('Lock Screen');
    });

    it('distinguishes shared home history from calendars removed with the account', () => {
        const html = renderToStaticMarkup(<PrivacyPage />);
                expect(html).toContain('Other members keep the home and its history');
        expect(html).not.toContain('delete it for everyone');
        expect(html).toContain('calendars you added and their upcoming trips, even if other members keep the home');
        expect(html).toContain('doesn’t delete anything from your original calendar');
    });

    it('describes copies that can outlast account deletion', () => {
        const html = renderToStaticMarkup(<PrivacyPage />);
        expect(html).toContain('Archived energy history takes longer to remove');
        expect(html).toContain('older backups have to be removed by hand');
        expect(html).not.toContain('until their normal expiration');
        expect(html).not.toContain('development');
        expect(html).toContain('Axiom');
        expect(html).toContain('can’t erase copies another app already received');
        expect(html).toContain('doesn’t remove Grid Squirrel from your Tesla account');
    });

    it('tells people older Tesla connections may use the earlier name', () => {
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
