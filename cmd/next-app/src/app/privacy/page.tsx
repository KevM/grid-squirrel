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
            <PageHeader title="Privacy Policy" description="Draft for the Grid Squirrel website and iOS app." className="mb-8" />
            <div className="space-y-6 text-gray-700 dark:text-gray-300">
                <p>This policy explains how Grid Squirrel handles your information when you use the website, iOS app, or optional integrations.</p>
                <SectionCard title="Tesla account and energy information" bodyClassName="space-y-4">
                    <p>When you connect Tesla, Tesla handles your sign-in. Grid Squirrel receives account identifiers, your email address when provided by Tesla, and authorization tokens for the permissions you grant. We do not receive your Tesla password.</p>
                    <p>Our server stores connected energy-site information, including site names, identifiers, utility and time zone information, energy readings, battery status, rate plans, and settings. Tesla site responses may include location information. We use this data to show your dashboard, history, bill estimates, and Smart Shift recommendations. Smart Shift jobs are saved to your home so they’re available on the web and in the iOS app.</p>
                    <p>We use solar production history to estimate the size, tilt and direction of your panels. Our server saves detected layouts, your edits and progress loading your history.</p>
                    <p>If you use Battery Saver and grant the required command permission, Grid Squirrel stores Battery Saver settings and status and sends the backup reserve changes you request to Tesla. Scheduled checks use energy readings to monitor Battery Saver and restore your previous reserve.</p>
                </SectionCard>
                <SectionCard title="Home location and solar estimates" bodyClassName="space-y-4">
                    <p>With your permission, the iOS app can use your current location once during setup. You can also search with Apple Maps or drop a pin. On the website, Open-Meteo receives your place searches, and Zippopotam.us may receive a 5-digit US ZIP code when Open-Meteo returns no match. Rounding your saved location does not change the search text these services receive.</p>
                    <p>We round the home coordinates you choose to two decimal places before sending them to Grid Squirrel. Our server saves them with your home. Everyone who shares the home can see its solar setup, including the location and panel layout. The iOS app can use built-in maps to suggest a country. We use the saved country to check which rate plans are available.</p>
                    <p>The iOS app uses weather and your saved panel layout to estimate solar production on your device. Our server calculates Solar Health and Savings using home data such as production history and electricity rates. Both the app and our server request weather from Open-Meteo using rounded coordinates. Historical weather requests include the home’s time zone and date range. These requests leave out your panel layout and energy readings.</p>
                </SectionCard>
                <SectionCard title="EV Calendars" bodyClassName="space-y-4">
                    <p>Everyone who shares your home can see upcoming trip titles, times and map locations. Choose a calendar you’re comfortable sharing. Smart Shift uses the private calendar link you provide, without asking for access to your phone’s calendars. We encrypt the link when we store it. Your calendar provider receives our requests for events.</p>
                    <p>We use event titles, times and locations to plan charging. Apple Maps receives destinations and your saved home location as needed to estimate drives. The iOS app also asks Apple Maps for directions between stops to draw routes.</p>
                    <p>We save shortened titles, trip times, estimated distance and energy, and codes that identify events and places. When we process finished trips, we update the car’s estimated charge and remove those trips from the forecast. Details can remain if processing is delayed. We may keep the expected return time to tell when the car is available again.</p>
                    <p>Remove a calendar in EV Calendars to stop fetching it and remove its upcoming trips. Deleting your account removes the calendars you added and their upcoming trips, even when other members keep the home. This does not delete events from your original calendar.</p>
                    <p>Your home stores ignored places separately. The label and a code derived from the address can remain after you remove a calendar. Choose Stop Ignoring to remove a place.</p>
                </SectionCard>
                <SectionCard title="Saved data and offline access" bodyClassName="space-y-4">
                    <p>The iOS app saves your session, selected home, preferences, jobs, readings, solar setup and forecasts on your device. Check the time shown on saved readings. They may be out of date.</p>
                    <p>Even after account deletion, an offline device may still show saved readings for up to seven days from the last successful check of which homes you can access. After that, the app hides home data until it can check your session online and verify access again.</p>
                    <p>When the app runs after offline access expires, it tries to clear saved home data. It also tries to clear that data when you sign out or it detects you’ve lost access. Cleanup can fail, and we can’t remotely erase an inactive device on a schedule. Items in the iOS Keychain may remain after you remove the app.</p>
                </SectionCard>
                <SectionCard title="Widgets, Live Activities and reminders" bodyClassName="space-y-4">
                    <p>Today energy widgets use saved readings and can request updates independently of the app. They send your selected home’s identifier and sign-in information to our server to check access and fetch readings. Widget requests can leave your home’s identifier in our service logs along with response times and errors. We use those logs to investigate service problems.</p>
                    <p>For Battery Saver Live Activities, we link your account and Battery Saver session to a registration ID, a push address for that activity, whether updates go to Apple’s test or production service, and an expiry time. We send updates through Apple Push Notification service.</p>
                    <p>The app schedules EV charging reminders on your device. People who can see your screen may see energy readings, Battery Saver status or reminders, including on the Lock Screen. Widgets and Live Activities check offline access when they display data. An old display may stay visible until iOS refreshes it.</p>
                </SectionCard>
                <SectionCard title="How information is used and shared" bodyClassName="space-y-4">
                    <p>We use account and energy information to provide the features you request, keep your connection working, and investigate service problems. We do not sell your personal data or use it for advertising tracking.</p>
                    <p>The service runs on Vercel and uses a hosted PostgreSQL database on Supabase. Older energy history is stored with Cloudflare R2. Those providers process information needed to host and operate Grid Squirrel. We use Axiom to investigate service problems. Requests may produce operational logs containing technical details such as request paths, identifiers, IP addresses, and errors.</p>
                    <p>Resend delivers sign-in codes, account messages and occasional announcements. We sync confirmed email addresses to a contact list at Resend for announcements. Resend processes the address, message and unsubscribe preference. Each announcement includes an unsubscribe link. You can still receive account messages after you unsubscribe.</p>
                    <p>You can also sign in with a link or code emailed to an address you confirm, and optionally with a passkey. If you add a passkey, we store its identifier and public key with your account, a use counter, creation and last-use dates, supported ways to connect and whether it’s backed up. We don’t receive the private key, your fingerprint or a face scan. You can remove a passkey on your account page.</p>
                    <p>Tesla processes your sign-in and API requests under its own privacy policy. You can preview a support report on your device. It may include app and system versions or browser and connection details. Previewing it sends nothing to support. If you share it, the recipient gets the information you include.</p>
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
                    <p>Server data can remain after you sign out or uninstall the app. Signing out is not a request to delete your account.</p>
                    <p>Disconnect Tesla removes the Tesla access tokens Grid Squirrel stores but keeps your homes’ history and settings. Other members may still have their own Tesla connections.</p>
                    <p>You can revoke Grid Squirrel’s access in your Tesla account&apos;s third-party app settings. Revoking Tesla access prevents future authorized API requests but does not automatically erase previously stored data. {TRANSITION_COPY.teslaAppListing}</p>
                    <p>Open <Link tabIndex={0} href="/account-delete" prefetch={false} className="text-primary underline">Delete Account</Link> on the website or choose Delete account in the iOS app to review the details in your browser. Check which account is signed in there before you confirm. If Battery Saver needs to restore your backup reserve, you may need to reconnect Tesla or wait for confirmation before deletion can finish.</p>
                    <p>Deleting your account removes your TRMNL installations and any homes where you’re the only member, including their energy history, rate plans and settings. Deleting your account ends your membership in each shared home. Other members keep the home and its history until the last member leaves. When members review account deletion, they can see the masked email addresses of other members of that home when available.</p>
                    <p>Archived history for deleted homes can take longer to remove. Backups and operational logs may still contain information after deletion. Some older backups require manual removal. Development copies can include account email addresses and energy history.</p>
                    <p>Deleting your account does not remove Grid Squirrel from your Tesla account&apos;s approved apps. We offer a link to do that after deletion. If an older version of the iOS app saved a solar layout in your private iCloud, you can remove it in your iPhone&apos;s iCloud settings.</p>
                    <p>To request access or correction of your data, or if you cannot sign in to delete your account, email <a tabIndex={0} href={`mailto:${SUPPORT_EMAIL}`} className="text-primary underline">{SUPPORT_EMAIL}</a>. We may need to verify account ownership.</p>
                </SectionCard>
                <SectionCard title="Privacy questions and changes" bodyClassName="space-y-4">
                    <p>Email <a tabIndex={0} href={`mailto:${SUPPORT_EMAIL}`} className="text-primary underline">{SUPPORT_EMAIL}</a> with privacy questions. You can also visit our <Link tabIndex={0} href="/support" className="text-primary underline">support page</Link>.</p>
                </SectionCard>
            </div>
        </PageShell>
    );
}
