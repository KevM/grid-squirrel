import { CALENDAR_SHARING_NOTICE } from '@/features/ev-calendar/presentation/sharing-notice';
import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/ui/PageHeader';
import { PageShell } from '@/components/ui/PageShell';
import { SectionCard } from '@/components/ui/SectionCard';
import { BRAND_NAME, SUPPORT_EMAIL, TRANSITION_COPY } from '@/lib/brand';

export const metadata: Metadata = {
    title: `Privacy Policy | ${BRAND_NAME}`,
    description: 'What Grid Squirrel collects, who can see it, which companies handle it, and how to delete it.',
    alternates: { canonical: '/privacy' },
};

const LINK_CLASS = 'text-primary underline';

/** Every company that receives personal data, and what it gets. Keep in step with the code that calls it. */
const COMPANIES = [
    { name: 'Tesla', receives: 'Handles your Tesla sign-in, our requests for your Powerwall data, and the backup reserve or rate plan changes you ask us to make. Tesla’s own privacy policy applies.' },
    { name: 'Vercel', receives: 'Runs our website and server, so everything you send us passes through it. It also keeps our request logs and private backups of our database.' },
    { name: 'Supabase', receives: 'Hosts our main database, including your account, homes, energy readings and settings.' },
    { name: 'Cloudflare', receives: 'Carries traffic between you and our website, and stores older energy history in its R2 storage service.' },
    { name: 'Axiom', receives: 'Stores logs we use to find and fix problems. They can include home identifiers, response times and errors.' },
    { name: 'Resend', receives: 'Sends our email. It gets your address, the message and whether you’ve unsubscribed, and it tells us whether the message was delivered.' },
    { name: 'Apple', receives: 'Apple Maps gets the places you search for in the iOS app, plus trip destinations and your home’s saved location if you use EV Calendars. If you turn on destination weather, Apple Weather gets approximate trip destinations from your calendar. Apple also delivers Live Activity updates.' },
    { name: 'Open-Meteo', receives: 'Gets your home’s rounded location for weather, and the places you search for on our website.' },
    { name: 'Zippopotam.us', receives: 'May get a 5-digit US ZIP code you search for on our website, if Open-Meteo finds no match.' },
    { name: 'Your calendar provider', receives: 'Gets our requests for events, if you add a calendar.' },
    { name: 'TRMNL', receives: 'Gets the dashboard information shown on your display, if you connect one.' },
    { name: 'Fastmail', receives: 'Hosts our support mailbox, so it holds the messages you send to our support address and our replies.' },
];

function SupportEmail() {
    return <a tabIndex={0} href={`mailto:${SUPPORT_EMAIL}`} className={LINK_CLASS}>{SUPPORT_EMAIL}</a>;
}

function DeleteAccountLink({ children }: { children: string }) {
    return <Link tabIndex={0} href="/account-delete" prefetch={false} className={LINK_CLASS}>{children}</Link>;
}

export default function PrivacyPage() {
    return (
        <PageShell maxWidth="lg" padding="default" fullHeight={false}>
            <PageHeader title="Privacy Policy" description="Effective December 29, 2026" className="mb-8" />
            <div className="space-y-6 text-gray-700 dark:text-gray-300">
                <p>This policy covers the Grid Squirrel website, the iOS app and the connections you can add to them.</p>
                <SectionCard title="The short version">
                    <ul className="list-disc space-y-2 pl-5">
                        <li>We collect your account details, your home’s energy data from Tesla, and the information you add yourself.</li>
                        <li>We use it to show your energy use, estimate your bill and suggest cheaper times to run things.</li>
                        <li>We don’t sell your personal data or use it for advertising.</li>
                        <li>Other members of your home can see its energy data, location and settings.</li>
                        <li>Other companies host our service, send our email and provide maps and weather. We list them below.</li>
                        <li>You can <DeleteAccountLink>delete your account</DeleteAccountLink> at any time. Some copies take longer to remove.</li>
                    </ul>
                </SectionCard>
                <SectionCard title="What we collect" bodyClassName="space-y-4">
                    <p><strong>Your account.</strong> You can sign in to Grid Squirrel with an emailed link or code, or with a passkey you’ve set up. We save your email address and when you confirmed it.</p>
                    <p>If you add a passkey, we save an identifier and public key, a use counter, the dates you created and last used it, the ways it can connect and whether it’s backed up. We don’t receive the private key, your fingerprint or a face scan. You can remove a passkey on your account page.</p>
                    <p><strong>Your Tesla account.</strong> To connect your Powerwall, you sign in to Tesla on Tesla’s website. We never receive your Tesla password. Tesla gives us account identifiers, your email address when available, and access tokens for the permissions you grant. We encrypt the Tesla access tokens when we save them. We save your name from Tesla. Your account page also shows your Tesla profile photo, but we don’t save a copy of the photo.</p>
                    <p><strong>Your home’s energy.</strong> From Tesla we get your home’s name, identifiers, utility, time zone, energy readings, battery status, rate plans and settings. Tesla’s response may include location information.</p>
                    <p><strong>What you add.</strong> We save your Smart Shift jobs, including car details, along with rate plan changes, your home’s location, your solar panel layout and what you paid for solar and Powerwall if you enter it. If you use Battery Saver, we save its settings and history.</p>
                    <p><strong>Technical logs.</strong> Our servers log requests to keep the service working. Logs can include the page or feature requested, identifiers, IP addresses and errors. For sign-in requests, we also log a scrambled form of your IP address and the country it came from.</p>
                    <p><strong>Cookies and browser storage.</strong> We use cookies to keep you signed in, finish sign-in safely and remember whether you use a passkey. Your browser also stores choices such as the last tab you opened. We don’t use advertising or analytics cookies.</p>
                    <p><strong>Support.</strong> If you email support, we receive your email address and the information you include in your message.</p>
                </SectionCard>
                <SectionCard title="How we use it" bodyClassName="space-y-4">
                    <p>We use your account and energy data to run the features you choose, keep your Tesla connection working and fix problems.</p>
                    <p>Our server estimates your bills, finds good times for Smart Shift jobs, and works out your panels’ size, tilt and direction from past solar production. Our server calculates Solar Health and Savings from your production history and electricity rates.</p>
                    <p>If you turn on Battery Saver, we send the backup reserve changes to Tesla. We then check your energy readings on a schedule so we can restore your previous reserve.</p>
                    <p>We email you sign-in codes, account messages and occasional announcements. We keep confirmed email addresses in a contact list at Resend for announcements. Each announcement has an unsubscribe link. You’ll still get account messages after you unsubscribe.</p>
                </SectionCard>
                <SectionCard title="Your home’s location" bodyClassName="space-y-4">
                    <p>We use your home’s location for solar forecasts, rate plans and EV trips. In the iOS app, you can use your current location once, search with Apple Maps or drop a pin. On our website, Open-Meteo receives your place searches.</p>
                    <p>We round the location to two decimal places, which is within about a kilometer, before the app or website saves it to your home. Search services still receive the text you type.</p>
                    <p>The app and our server both request weather from Open-Meteo using the rounded location. Requests for past weather include your home’s time zone and the dates. They leave out your panel layout and energy readings. The iOS app then uses the forecast and your panel layout to estimate solar production on your device.</p>
                    <p>The app can suggest your country from that location, without sending it to a map service. We save the country to find rate plans available to you.</p>
                </SectionCard>
                <SectionCard title="EV Calendars" bodyClassName="space-y-4">
                    <p>EV Calendars is optional. You give us a private calendar link, and we use event titles, times and locations to plan charging. We encrypt the link when we save it. We don’t ask for access to the calendars on your phone.</p>
                    <p>{CALENDAR_SHARING_NOTICE}</p>
                    <p>Apple Maps receives your destinations and your home’s saved location so we can estimate drives. The iOS app also asks Apple Maps for directions between stops to draw your route. On our website, your browser loads the trip map from Apple.</p>
                    <p>Show destination weather is off by default in EV Calendars on iOS. When it’s on, your phone requests hourly forecasts from Apple Weather using coordinates rounded to two decimal places. If your calendar only provides an address, our server looks up the U.S. ZIP code or city and state in a local Census directory. No address goes to a separate weather geocoding service. It matches the forecast to the event time on your phone. We don’t send Apple Weather event titles, addresses, times or calendar identifiers. Forecasts stay in memory for up to an hour.</p>
                    <p>We check event titles and notes for car tags. For each calendar, we keep the list of tags that matched your cars at the last successful sync. We replace that list on the next successful sync and delete it when you remove the calendar.</p>
                    <p>We save shortened event titles, trip times, estimated distance and energy, and codes that stand for each event and place. After a trip ends, we update your car’s estimated charge and delete the trip. Details can remain if processing is delayed. We may keep the expected return time to tell when the car is available again.</p>
                    <p>When you remove a calendar, we stop fetching it and delete its upcoming trips. This doesn’t delete anything from your original calendar.</p>
                    <p>If you ignore a place, its label and a code made from the address stay after you remove a calendar. Choose Stop Ignoring to delete them. Deleting your account removes the places you ignored.</p>
                </SectionCard>
                <SectionCard title="On your iPhone" bodyClassName="space-y-4">
                    <p><strong>Saved data.</strong> The iOS app saves your sign-in, selected home, preferences, jobs, readings, solar setup and forecasts on your device. This lets it open quickly and work offline.</p>
                    <p><strong>Offline use.</strong> You can see saved readings offline for up to seven days from the last successful check of which homes you can access. After that, the app hides home data until it can check your session online. Saved home data stays on your device after offline access expires, so the app can use it again once it confirms your access.</p>
                    <p>The app tries to clear saved home data when you sign out, switch accounts or lose access to a home. Cleanup can fail, and we can’t erase a device remotely. Items in the iOS Keychain may remain after you remove the app.</p>
                    <p><strong>Widgets.</strong> Today energy widgets show saved readings and can request updates independently of the app. They send your home’s identifier and sign-in information to our server. These requests can leave your home’s identifier in our service logs, along with response times and errors.</p>
                    <p><strong>Live Activities.</strong> To update Battery Saver on your Lock Screen, we save a registration ID, the push address Apple needs to update it, which Apple push service to use and when it expires. These are linked to your account and Battery Saver session. Updates go through the Apple Push Notification service.</p>
                    <p><strong>Reminders.</strong> The app schedules EV charging reminders on your device.</p>
                    <p>Anyone who can see your screen may see readings, Battery Saver status and reminders, including on the Lock Screen. An old widget or Live Activity can stay visible until iOS refreshes it.</p>
                </SectionCard>
                <SectionCard title="Who else can see your data" bodyClassName="space-y-4">
                    <p><strong>People who share your home.</strong> Every member can see the home’s energy data, bills, jobs and solar setup, including the location and panel layout. They can also see your name and a masked version of your email address, such as j***@e***, and the names of the apps and services you’ve connected.</p>
                    <p><strong>AI apps.</strong> When you connect an AI app, you choose which homes it can read. It can see live power, daily energy use, bill estimates and Smart Shift recommendations. It can’t change anything. If you copy a rate plan prompt into an AI app yourself, that app gets what you paste.</p>
                    <p><strong>Integration tokens.</strong> A token you create lets another service read the current bill for one home. It can’t change anything.</p>
                    <p>Disconnect an AI app or revoke a token in Connections to stop future access. We can’t erase copies another app already received. That app’s privacy policy applies to them.</p>
                    <p><strong>TRMNL displays.</strong> If you connect a TRMNL display, we share the dashboard information it shows. We save your TRMNL access token, account and installation identifiers, display settings and the account information TRMNL sends us, including your email address.</p>
                    <p>We keep these records until you uninstall through TRMNL or delete your Grid Squirrel account. Uninstalling doesn’t delete your account or energy history. If TRMNL’s uninstall message doesn’t reach us, the records can remain. Email {SUPPORT_EMAIL} to have them removed.</p>
                </SectionCard>
                <SectionCard title="Companies that handle data" bodyClassName="space-y-4">
                    <p>These companies receive data so we can run Grid Squirrel or provide a feature you use.</p>
                    <dl className="space-y-3">
                        {COMPANIES.map(({ name, receives }) => (
                            <div key={name} className="sm:grid sm:grid-cols-[11rem_1fr] sm:gap-4">
                                <dt className="font-semibold">{name}</dt>
                                <dd>{receives}</dd>
                            </div>
                        ))}
                    </dl>
                </SectionCard>
                <SectionCard title="How long we keep it" bodyClassName="space-y-4">
                    <p>We keep your account until you delete it. We keep a home’s energy history, rate plans and settings until its last member leaves, so you can compare one year with another. We don’t currently delete accounts or homes for being inactive.</p>
                    <p>We also keep some records for a limited time. These are our targets, and some still depend on manual cleanup:</p>
                    <ul className="list-disc space-y-2 pl-5">
                        <li>Hosting logs: one day.</li>
                        <li>Logs we use to fix problems: 30 days.</li>
                        <li>Records of emails we send: 30 days after sending.</li>
                        <li>Support messages: 90 days after we close your request.</li>
                        <li>Database backups: 90 days. This limit isn’t automatic yet, so some backups are older.</li>
                    </ul>
                    <p>Signing out or removing the app doesn’t delete anything from our servers.</p>
                    <p>Disconnecting Tesla deletes the Tesla access tokens we saved but keeps your homes’ history and settings. Other members may still have their own Tesla connections.</p>
                    <p>You can also remove Grid Squirrel in your Tesla account’s third-party app settings. That stops future access but doesn’t delete data we already have. {TRANSITION_COPY.teslaAppListing}</p>
                </SectionCard>
                <SectionCard title="Deleting your account" bodyClassName="space-y-4">
                    <p>You can <DeleteAccountLink>delete your account on our website</DeleteAccountLink>, or choose Delete account in the iOS app. Either way, you’ll review the details in your browser. Check which account is signed in there before you confirm.</p>
                    <p>If Battery Saver still needs to restore your backup reserve, you may need to reconnect Tesla or wait for confirmation before we can delete your account.</p>
                    <p><strong>What we delete.</strong> We delete your account, your TRMNL connections, and the calendars you added and their upcoming trips, even if other members keep the home. If you’re a home’s only member, we also delete the home with its energy history, rate plans and settings.</p>
                    <p><strong>What stays with a shared home.</strong> You leave each shared home. Other members keep the home and its history until the last member leaves.</p>
                    <p><strong>What takes longer.</strong> Archived energy history takes longer to remove. We aim to finish within seven days, but it can take longer if a step fails. Backups and logs can still contain your information after deletion, and some older backups have to be removed by hand.</p>
                    <p><strong>What we can’t delete.</strong> Even after account deletion, an offline device may still show saved readings until its seven days run out. Deleting your account doesn’t remove Grid Squirrel from your Tesla account’s approved apps. We’ll give you a link to do that. If an older version of the iOS app saved a solar layout in your private iCloud, you can remove it in your iPhone’s iCloud settings.</p>
                </SectionCard>
                <SectionCard title="Your rights where you live" bodyClassName="space-y-4">
                    <p>Wherever you live, you can ask us for a copy of your personal data, ask us to correct it or ask us to delete it. It’s free, and we won’t treat you differently for asking. Someone you authorize can ask for you.</p>
                    <p>Email <SupportEmail />. We aim to answer within 30 days. If we can’t do what you ask, we’ll tell you why, and you can reply to ask us to look again.</p>
                    <p><strong>Where your data is handled.</strong> Our server and main database are in the United States. Some of the companies listed above may handle data in other countries. If you live outside the United States, your data is handled under the laws of those places, and courts or authorities there may be able to require access to it.</p>
                    <p><strong>United States.</strong> Your state may give you more privacy rights. We don’t sell personal data or share it for targeted advertising. You can also contact your state’s attorney general.</p>
                    <p><strong>Canada.</strong> You can withdraw your consent by disconnecting Tesla, removing a feature’s data or deleting your account. If we don’t resolve a concern, you can contact the <a tabIndex={0} href="https://www.priv.gc.ca/" className={LINK_CLASS}>Office of the Privacy Commissioner of Canada</a> or your provincial privacy regulator.</p>
                    <p><strong>Australia.</strong> If you think we’ve mishandled your personal information, email us first so we can look into it and reply. If we don’t resolve it, you can contact the <a tabIndex={0} href="https://www.oaic.gov.au/" className={LINK_CLASS}>Office of the Australian Information Commissioner</a>.</p>
                    <p><strong>Children.</strong> Grid Squirrel is for people who manage a home’s energy. It isn’t meant for children, and we don’t knowingly collect personal data from anyone under 13. If you think a child has given us their data, email us and we’ll delete it.</p>
                </SectionCard>
                <SectionCard title="Questions and changes" bodyClassName="space-y-4">
                    <p>Email <SupportEmail /> to ask a privacy question, get a copy of your data or correct it, or if you can’t sign in to delete your account. We may ask you to confirm that the account is yours.</p>
                    <p>You can also visit our <Link tabIndex={0} href="/support" className={LINK_CLASS}>support page</Link>.</p>
                    <p>If we change this policy, we’ll update it here and change the date at the top.</p>
                </SectionCard>
            </div>
        </PageShell>
    );
}
