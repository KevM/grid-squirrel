import { SupportDiagnostics } from '@/components/support-diagnostics';
import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/ui/PageHeader';
import { PageShell } from '@/components/ui/PageShell';
import { SectionCard } from '@/components/ui/SectionCard';
import { RedirectBanner } from '@/components/brand/RedirectBanner';
import { BRAND_NAME, SUPPORT_EMAIL, TRANSITION_COPY } from '@/lib/brand';

export const metadata: Metadata = {
    title: `Support | ${BRAND_NAME}`,
    description: 'Get help with the Grid Squirrel iOS app, Tesla sign-in, energy readings, and account or privacy requests.',
    alternates: { canonical: '/support' },
};

export default function SupportPage() {
    return (
        <>
        <RedirectBanner />
        <PageShell maxWidth="lg" padding="default" fullHeight={false}>
            <PageHeader title="Support" description="Get help with the iOS app and website." className="mb-8" />
            <div className="space-y-6 text-gray-700 dark:text-gray-300">
                <SectionCard title="Contact and report a problem" bodyClassName="space-y-4">
                    <p>Email <a tabIndex={0} href={`mailto:${SUPPORT_EMAIL}`} className="text-primary underline">{SUPPORT_EMAIL}</a> for help.</p>
                    <p>Join the <a tabIndex={0} href="https://discord.gg/KCweVtVNAB" className="text-primary underline" target="_blank" rel="noopener noreferrer">Discord community</a> for help from the maintainer and other users. You can also <a tabIndex={0} href="https://github.com/KevM/pwusage/issues" className="text-primary underline" target="_blank" rel="noopener noreferrer">report a bug on GitHub</a>.</p>
                    <p>Include what happened, what you expected, and how to reproduce it. On iPhone or iPad, open Settings, then About, and include the Version shown there along with your iOS or iPadOS version. For the website, include your browser and the page where it happened.</p>
                    <p>Discord and GitHub are public channels. Do not post passwords, authorization tokens, home addresses, or private account information. Redact screenshots before sharing them.</p>
                    <SupportDiagnostics />
                </SectionCard>
                <SectionCard title="Sign-in and connected sites" bodyClassName="space-y-4">
                    <p>Grid Squirrel requires a Tesla account with access to a supported energy site. Sign-in opens Tesla&apos;s secure login flow. If your session has expired, sign in again. A Tesla account that only has vehicles will not provide a Powerwall dashboard.</p>
                    <p>If a feature asks you to reconnect Tesla, review and grant the requested permission. Battery Saver needs the Energy Product Commands permission to change your Powerwall backup reserve.</p>
                </SectionCard>
                <SectionCard title="Stale readings or connection problems" bodyClassName="space-y-4">
                    <p>Check your connection, then pull down on the dashboard to refresh. The app can display saved data while offline; check its timestamps and saved-data notice. Missing or old battery charge appears as unknown rather than a fresh reading.</p>
                    <p>Bill estimates depend on your saved rate plan and energy data and may differ from your utility bill. If the app says it is newer than the server, report the message and app build number so we can check the deployment.</p>
                </SectionCard>
                <SectionCard title="What can be recovered after an outage?" bodyClassName="space-y-4">
                    <p>We schedule daily backups of Grid Squirrel. If we need to restore from a backup, changes you made after the last successful backup may be lost. We can’t guarantee an exact recovery time or restore your account to a specific moment.</p>
                    <p>We may be able to fill gaps in your energy history using readings still available from Tesla. If readings are missing after service returns, email us the dates and times you’re missing. Please leave out your home address and account details.</p>
                </SectionCard>
                <SectionCard title="Rate plans and Time of Use" bodyClassName="space-y-4">
                    <p>Grid Squirrel works best with a Time of Use rate plan. A Time of Use rate plan splits the day into rate periods, like Peak and Off-Peak, each with its own rate. Your Powerwall can store energy when it is cheap and use it when rates are high, and Smart Shift finds the cheapest time to start a job like charging the car.</p>
                    <p>If your bill estimate or rate periods look wrong, open Site Settings, then Billing and Rate Plans on the web, or Settings, then Rate Plans on iPhone or iPad. Choose Check Tesla to look for the plan saved on your Powerwall. You can also choose or edit the plan Grid Squirrel uses. Sync to Tesla sends the plan in effect today to your Powerwall after you confirm.</p>
                </SectionCard>
                <SectionCard title="Battery Saver and solar forecasts" bodyClassName="space-y-4">
                    <p>Battery Saver keeps a big job, like charging the car, from running down your Powerwall: after you confirm, it raises your backup reserve so solar and the grid cover the job. When you turn it off, Battery Saver tries to restore your previous backup reserve.</p>
                    <p>If service is interrupted or Battery Saver’s status is unavailable, check your backup reserve in the Tesla app. Wait until Grid Squirrel shows the current status before starting Battery Saver again. If the reserve looks wrong, contact support.</p>
                    <p>Solar forecasts are built in and automatic. The app estimates your rooftop solar production using your panel layout and weather forecasts, with no external account or API key required. If a solar forecast is unavailable or your panel layout is still being determined, Smart Shift falls back to your historical solar production patterns.</p>
                </SectionCard>
                <SectionCard title="Planning car charging" bodyClassName="space-y-4">
                    <p>To plan charging around upcoming drives, set up a car in Smart Shift and save your home location in Solar System. Then open EV Calendars in your home’s settings and add your calendar’s private .ics link. Timed events with driving locations can count toward the charging plan.</p>
                    <p>If a trip is missing, check that the event has a location and falls within the next 10 days. In EV Calendars, check the calendar’s driving limit and sync status. In Smart Shift, you can confirm your car’s current battery level to improve the estimate.</p>
                </SectionCard>
                <SectionCard title="Account and privacy requests" bodyClassName="space-y-4">
                    <p>To delete your account, go to <Link tabIndex={0} href="/account-delete" prefetch={false} className="text-primary underline">Delete Account</Link>. For other account-data requests, or if you cannot sign in, email <a tabIndex={0} href={`mailto:${SUPPORT_EMAIL}`} className="text-primary underline">{SUPPORT_EMAIL}</a>. We may need to verify account ownership before acting on your request. Signing out or uninstalling does not delete your server account. Revoking access in Tesla stops future authorized requests.</p>
                    <p>Read our <Link tabIndex={0} href="/privacy" className="text-primary underline">privacy policy</Link> for details about account information, energy history, and local app data.</p>
                </SectionCard>
                <SectionCard title={TRANSITION_COPY.supportQuestion} bodyClassName="space-y-4">
                    <p>{TRANSITION_COPY.supportAnswer}</p>
                </SectionCard>
                <SectionCard title="Displays, AI apps, and integrations" bodyClassName="space-y-4">
                    <p>See the <Link tabIndex={0} href="/trmnl" className="text-primary underline">TRMNL guide</Link> to set up your display or the <Link tabIndex={0} href="/mcp" className="text-primary underline">AI app guide</Link> to connect an assistant.</p>
                    <p>To manage connections on the web, open Site Settings, then Connections. Open Connection FAQ there for help reading your bill from another app with an integration token.</p>
                </SectionCard>
            </div>
        </PageShell>
        </>
    );
}
