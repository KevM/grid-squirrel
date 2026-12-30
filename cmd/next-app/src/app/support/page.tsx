import type { Metadata } from 'next';
import Link from 'next/link';
import { accountsSignInEnabled } from '@/lib/accounts/accounts-flag';
import { PageHeader } from '@/components/ui/PageHeader';
import { PageShell } from '@/components/ui/PageShell';
import { SectionCard } from '@/components/ui/SectionCard';
import { RedirectBanner } from '@/components/brand/RedirectBanner';
import { BRAND_NAME, SUPPORT_EMAIL, TRANSITION_COPY } from '@/lib/brand';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
    title: `Support | ${BRAND_NAME}`,
    description: 'Get help with the Grid Squirrel iOS app, sign-in, energy readings, and account or privacy requests.',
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
                    <p>Include what happened, what you expected, and how to reproduce it. On iPhone or iPad, open Settings, then About, and include the Version shown there along with your iOS or iPadOS version. For the website, include your browser and the page where it happened.</p>
                    <p>Leave passwords, authorization tokens, home addresses, and private account details out of your email. Hide sensitive information in screenshots.</p>
                </SectionCard>
                <SectionCard title="Sign-in and connected homes" bodyClassName="space-y-4">
                    {accountsSignInEnabled() ? (
                        <>
                            <p>Sign in to Grid Squirrel with an email code or a passkey if available. Use the email address you confirmed with Grid Squirrel, even if it differs from your Tesla email. If you’ve only ever signed in through Tesla, use the email address you used with Tesla.</p>
                            <p>To see your Powerwall, connect a Tesla account that has access to your home. An account with only vehicles won’t show a Powerwall dashboard.</p>
                        </>
                    ) : (
                        <p>Sign in with Tesla using the account that has access to your Powerwall. An account with only vehicles won’t show a Powerwall dashboard.</p>
                    )}
                    <p>If a feature asks you to reconnect Tesla, review and grant the requested permission. Battery Saver needs the Energy Product Commands permission to change your Powerwall backup reserve.</p>
                </SectionCard>
                <SectionCard title="Stale readings or connection problems" bodyClassName="space-y-4">
                    <p>Check your connection, then pull down on the dashboard to refresh. When you’re offline, the app shows saved readings and when they were taken. If the last battery reading is missing or too old, the charge shows as unknown.</p>
                    <p>Bill estimates depend on your saved rate plan and energy data and may differ from your utility bill. If the app says it is newer than the server, email us the message and the app’s version.</p>
                </SectionCard>
                <SectionCard title="What can be recovered after an outage?" bodyClassName="space-y-4">
                    <p>We schedule daily backups of Grid Squirrel. If we need to restore from a backup, changes you made after the last successful backup may be lost. We can’t guarantee an exact recovery time or restore your account to a specific moment.</p>
                    <p>We may be able to fill gaps in your energy history using readings still available from Tesla. If readings are missing after service returns, email us the dates and times you’re missing. Leave out your home address and account details.</p>
                </SectionCard>
                <SectionCard title="Rate plans and Time of Use" bodyClassName="space-y-4">
                    <p>On a Time of Use plan, electricity prices change throughout the day. Smart Shift compares rates across periods like Peak and Off-Peak to find the cheapest time to charge your car or run another job.</p>
                    <p>If your bill estimate or rate periods look wrong, open Site Settings, then Billing and Rate Plans on the web, or Settings, then Rate Plans on iPhone or iPad. Choose Check Tesla to look for the plan saved on your Powerwall. You can also choose or edit the plan Grid Squirrel uses. Sync to Tesla sends the plan in effect today to your Powerwall after you confirm.</p>
                </SectionCard>
                <SectionCard title="Battery Saver and solar forecasts" bodyClassName="space-y-4">
                    <p>Battery Saver keeps a big job, like charging the car, from running down your Powerwall: after you confirm, it raises your backup reserve so solar and the grid cover the job. When you turn it off, Battery Saver tries to restore your previous backup reserve.</p>
                    <p>If service is interrupted or Battery Saver’s status is unavailable, check your backup reserve in the Tesla app. Wait until Grid Squirrel shows the current status before starting Battery Saver again. If the reserve looks wrong, contact support.</p>
                    <p>Solar forecasts use your panel layout and local weather forecasts, with no extra account or API key to set up. If a forecast is unavailable or your panel layout isn’t ready yet, Smart Shift uses your past solar production instead.</p>
                </SectionCard>
                <SectionCard title="Planning car charging" bodyClassName="space-y-4">
                    <p>To plan charging around upcoming drives, set up a car in Smart Shift and save your home location in Solar System. Then open EV Calendars in your home’s settings and add your calendar’s private .ics link. Timed events with driving locations can count toward the charging plan.</p>
                    <p>If a trip is missing, check that the event has a location and falls within the next 10 days. In EV Calendars, check the calendar’s driving limit and sync status. In Smart Shift, you can confirm your car’s current battery level to improve the estimate.</p>
                </SectionCard>
                <SectionCard title="Account and privacy requests" bodyClassName="space-y-4">
                    <p>To delete your account, go to <Link tabIndex={0} href="/account-delete" prefetch={false} className="text-primary underline">Delete Account</Link>. For other account-data requests, or if you cannot sign in, email <a tabIndex={0} href={`mailto:${SUPPORT_EMAIL}`} className="text-primary underline">{SUPPORT_EMAIL}</a>. We may ask you to confirm that the account is yours before making changes. Signing out or uninstalling does not delete your Grid Squirrel account. Revoking access in Tesla stops future authorized requests.</p>
                    <p>Read our <Link tabIndex={0} href="/privacy" className="text-primary underline">privacy policy</Link> for details about account information, energy history, and local app data.</p>
                </SectionCard>
                <SectionCard title={TRANSITION_COPY.supportQuestion} bodyClassName="space-y-4">
                    <p>{TRANSITION_COPY.supportAnswer}</p>
                </SectionCard>
                <SectionCard title="Displays, AI apps, and integrations" bodyClassName="space-y-4">
                    <p>See the <Link tabIndex={0} href="/trmnl" className="text-primary underline">TRMNL guide</Link> to set up your display or the <Link tabIndex={0} href="/mcp" className="text-primary underline">AI app guide</Link> to connect an assistant.</p>
                    <p>To manage connections on the web, open Site Settings, then Connections. For help reading your bill from another app, open Billing Integration Tokens under Apps &amp; Data.</p>
                </SectionCard>
            </div>
        </PageShell>
        </>
    );
}
