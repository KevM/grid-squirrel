import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/ui/PageHeader';
import { PageShell } from '@/components/ui/PageShell';
import { SectionCard } from '@/components/ui/SectionCard';
import { BRAND_NAME, SUPPORT_EMAIL, TRANSITION_COPY } from '@/lib/brand';

export const metadata: Metadata = {
    title: `Privacy Policy | ${BRAND_NAME}`,
    description: 'How Grid Squirrel handles Tesla account and energy data, optional calendars and connections, and data stored by the iOS app.',
    alternates: { canonical: '/privacy' },
};

export default function PrivacyPage() {
    return (
        <PageShell maxWidth="lg" padding="default" fullHeight={false}>
            <PageHeader title="Privacy Policy" description="For the Grid Squirrel website and iOS app. Updated December 20, 2026." className="mb-8" />
            <div className="space-y-6 text-gray-700 dark:text-gray-300">
                <p>This policy explains how Grid Squirrel handles your information when you use the website, iOS app, or optional integrations.</p>
                <SectionCard title="Tesla account and energy information" bodyClassName="space-y-4">
                    <p>When you connect Tesla, Tesla handles your sign-in. Grid Squirrel receives account identifiers, your email address when provided by Tesla, and authorization tokens for the permissions you grant. We do not receive your Tesla password.</p>
                    <p>Our server stores connected energy-site information, including site names, identifiers, utility and time zone information, energy readings, battery status, rate plans, and settings. Tesla site responses may include location information. We use this data to show your dashboard, history, bill estimates, and Smart Shift recommendations. Smart Shift jobs are saved to your home so they’re available on the web and in the iOS app.</p>
                    <p>If you share a home location or enter your panel details on the website or in the iOS app, Grid Squirrel saves them to your site. Our server stores the location rounded to two decimals (about 1 km), detected and entered panel layouts, and history-loading progress. It uses solar production history to estimate which way your panels face, how steeply they are tilted, and how large they are. History can finish loading in the background, and members of a shared site see the same solar setup.</p>
                    <p>If you use Battery Saver and grant the required command permission, Grid Squirrel stores Battery Saver settings and status and sends the backup reserve changes you request to Tesla. Scheduled checks use energy readings to monitor Battery Saver and restore your previous reserve.</p>
                </SectionCard>
                <SectionCard title="EV Calendars" bodyClassName="space-y-4">
                    <p>If you add a calendar for Smart Shift, Grid Squirrel encrypts the private link it uses to fetch events. We use upcoming event titles, times, and locations to estimate driving and plan when to charge. Apple Maps receives event locations and your saved home location as needed to estimate trips and show them on a map.</p>
                    <p>Upcoming trip details are visible to people who share access to the home in Grid Squirrel. We store trip times, shortened event titles, estimated distance and energy, and codes derived from event and location identifiers. We keep map coordinates returned by Apple and route shapes temporarily in memory.</p>
                    <p>As trips finish, we remove them from the forecast and use their energy estimates to update the car’s estimated charge. Remove a calendar in EV Calendars to stop fetching it and delete its upcoming trips. Deleting your account removes the calendars you added and their upcoming trips, even when other members keep the home. This does not delete events from your original calendar.</p>
                </SectionCard>
                <SectionCard title="Information on your device" bodyClassName="space-y-4">
                    <p>The iOS app stores your session, selected site, preferences, and cached jobs, dashboard readings, and forecasts on your device. Cached readings keep their original timestamps. If you delete your account in a browser, an offline device may still show saved readings until the app can check your session online.</p>
                    <p>The iOS app caches your site&apos;s solar setup on your device. Using built-in map data, it can work out your site&apos;s country from the saved location and send the country code to Grid Squirrel to check whether public US utility rate plans apply. You can also choose the country in the iOS app or on the website. On the website, location searches use Open-Meteo geocoding without saving your search text, and browser coordinates are rounded to two decimals before being sent. The iOS app sends rounded coordinates to Open-Meteo for forecasts and sends those coordinates, the site time zone, and the date range for historical weather. Your device estimates solar production and checks panel health locally. Your panel layout and production readings stay out of those requests.</p>
                    <p>Signing out clears the app&apos;s saved dashboard data and cached forecast state. Removing the app removes its local app data; iOS Keychain items may persist separately.</p>
                </SectionCard>
                <SectionCard title="How information is used and shared" bodyClassName="space-y-4">
                    <p>We use account and energy information to provide the features you request, keep your connection working, and investigate service problems. We do not sell your personal data or use it for advertising tracking.</p>
                    <p>The service runs on Vercel and uses a hosted PostgreSQL database on Supabase. Older energy history is stored with Cloudflare R2. Those providers process information needed to host and operate Grid Squirrel. We use Axiom to investigate service problems. Requests may produce operational logs containing technical details such as request paths, identifiers, IP addresses, and errors.</p>
                    <p>We send email through Resend: sign-in codes and account messages, and occasional announcements. Resend processes your email address and the message so it can be delivered. Every announcement has an unsubscribe link. Account messages, such as sign-in codes, are sent while you have an account.</p>
                    <p>You can also sign in with a link or code emailed to an address you confirm, and optionally with a passkey. The email address on your account is the one you confirmed. If you add a passkey, we store only its public key, a use counter and dates; your device keeps the private key. You can remove a passkey on your account page.</p>
                    <p>Tesla processes your sign-in and API requests under its own privacy policy. Open-Meteo processes forecast and historical weather requests from the app. Support services receive information you choose to submit.</p>
                </SectionCard>
                <SectionCard title="AI apps and integration tokens" bodyClassName="space-y-4">
                    <p>When you authorize an AI app, you choose which homes it can read. It can read energy use, bill estimates, and Smart Shift recommendations. An integration token you create can read the current bill for one home. Both connections give read-only access.</p>
                    <p>You can disconnect an AI app or revoke an integration token in Connections. This stops future access through that connection. Disconnecting an app or deleting your account cannot erase copies another app already received. Its own privacy policy applies to those copies.</p>
                </SectionCard>
                <SectionCard title="TRMNL integration" bodyClassName="space-y-4">
                    <p>If you install a TRMNL integration, Grid Squirrel shares the dashboard information needed to render your connected display. Our server stores your TRMNL OAuth access token, account and installation identifiers, display settings, and account information supplied by TRMNL, including your email address. We use these records to connect your display, authenticate integration requests, and maintain its settings.</p>
                    <p>Installation records remain until deleted. When you uninstall the integration through TRMNL and Grid Squirrel receives and verifies its uninstall notification, we delete the installation record, including its stored token and TRMNL account information. This does not delete your Grid Squirrel account, or energy history. Deleting your Grid Squirrel account also deletes the installation records you created. If an uninstall does not reach Grid Squirrel, or you want other associated data deleted, email {SUPPORT_EMAIL}.</p>
                </SectionCard>
                <SectionCard title="Retention and your choices" bodyClassName="space-y-4">
                    <p>Server data can remain after you sign out or uninstall the app. Energy history is subject to service retention settings; account records, rate plan history, and backups have separate lifecycles. Signing out is not a request to delete your account.</p>
                    <p>Disconnect Tesla removes the Tesla access tokens Grid Squirrel stores but keeps your homes’ history and settings. Other members may still have their own Tesla connections.</p>
                    <p>You can revoke Grid Squirrel’s access in your Tesla account&apos;s third-party app settings. Revoking Tesla access prevents future authorized API requests but does not automatically erase previously stored data. {TRANSITION_COPY.teslaAppListing}</p>
                    <p>Open <Link tabIndex={0} href="/account-delete" prefetch={false} className="text-primary underline">Delete Account</Link> on the website or choose Delete account in the iOS app to review the details in your browser. Check which account is signed in there before you confirm. If Battery Saver needs to restore your backup reserve, you may need to reconnect Tesla or wait for confirmation before deletion can finish.</p>
                    <p>Deleting your account removes your TRMNL installations and any homes where you’re the only member, including their energy history, rate plans and settings. Deleting your account ends your membership in each shared home. Other members keep the home and its history until the last member leaves. When members review account deletion, they can see the email addresses of other members of that home when available.</p>
                    <p>Archived history for deleted homes can take longer to remove. Backups and operational logs may still contain information after deletion. Some older backups require manual removal. Development copies can include account email addresses and energy history.</p>
                    <p>Deleting your account does not remove Grid Squirrel from your Tesla account&apos;s approved apps. We offer a link to do that after deletion. If an older version of the iOS app saved a solar layout in your private iCloud, you can remove it in your iPhone&apos;s iCloud settings.</p>
                    <p>To request access or correction of your data, or if you cannot sign in to delete your account, email <a tabIndex={0} href={`mailto:${SUPPORT_EMAIL}`} className="text-primary underline">{SUPPORT_EMAIL}</a>. We may need to verify account ownership.</p>
                </SectionCard>
                <SectionCard title="Privacy questions and changes" bodyClassName="space-y-4">
                    <p>Email <a tabIndex={0} href={`mailto:${SUPPORT_EMAIL}`} className="text-primary underline">{SUPPORT_EMAIL}</a> with privacy questions. You can also visit our <Link tabIndex={0} href="/support" className="text-primary underline">support page</Link>. Material changes will be reflected on this page with an updated date.</p>
                </SectionCard>
            </div>
        </PageShell>
    );
}
