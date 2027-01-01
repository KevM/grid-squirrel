import { DeletionDataNotice } from './deletion-data-notice';
import type { Metadata } from 'next';
import { AccountDeleteForm } from '@/features/account-deletion/components/AccountDeleteForm';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/Alert';
import { PageHeader } from '@/components/ui/PageHeader';
import { PageShell } from '@/components/ui/PageShell';
import { SectionCard } from '@/components/ui/SectionCard';
import { getAccountDeletionSites } from '@/features/account-deletion/server/account-deletion-service';
import { getCurrentUser } from '@/lib/auth-checks';
import { resolveReauthReason } from '@/lib/reauth';
import { SignInRequired } from '@/components/auth/SignInRequired';
import { accountFingerprint, logEvent, observePage } from '@/lib/observability';
import { parseTeslaAppId } from '@/lib/tesla-apps';
import { UserRepo } from '@/lib/user-repo';
import { BRAND_NAME } from '@/lib/brand';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
    title: `Delete Account | ${BRAND_NAME}`,
    robots: { index: false, follow: false },
};

export default observePage('/account-delete', async function AccountDeletePage() {
    // Deleting the account only needs a valid session, so a Tesla connection
    // that needs reconnecting does not block it.
    const reason = await resolveReauthReason({ requireTesla: false, requireEmail: false });
    if (reason) return <SignInRequired reason={reason} callbackPath="/account-delete" />;
    const user = await getCurrentUser();
    if (!user) return <SignInRequired reason="session-expired" callbackPath="/account-delete" />;

    const [sites, account] = await Promise.all([
        getAccountDeletionSites(user.id),
        new UserRepo().getAccountDetails(user.id),
    ]);
    if (!account) return <SignInRequired reason="session-expired" callbackPath="/account-delete" />;
    const email = account.email?.trim() || account.tesla_email?.trim();
    const soleSites = sites.filter(site => !site.shared);
    const sharedSites = sites.filter(site => site.shared);
    const batterySaverSites = sites.filter(site => site.batterySaverReserve !== null);
    logEvent('info', 'user.account-deletion.page-viewed', {
        accountId: accountFingerprint(user.id),
        siteCount: sites.length,
        sitesDeleted: soleSites.length,
        sitesRetained: sharedSites.length,
        batterySaverActive: batterySaverSites.length > 0,
    });

    return (
        <PageShell maxWidth="lg">
            <AccountDeleteForm teslaApp={parseTeslaAppId(account.connection_client)}>
                <PageHeader
                    title="Delete Account"
                    description="Permanently delete your Grid Squirrel account. This cannot be undone."
                    className="mb-6"
                />
                <div className="space-y-6">
                    <Alert variant="warning">
                        <AlertTitle>{email ? <>Signed in as <bdi className="break-all">{email}</bdi></> : 'Check your browser account'}</AlertTitle>
                        <AlertDescription>
                            Deletion applies to the account signed in here. Your iPhone may be using a different account.
                            If you’re unsure, cancel and sign in to the account you want to delete.
                        </AlertDescription>
                    </Alert>
                    {batterySaverSites.map(site => (
                        <Alert key={site.id} variant="warning">
                            <AlertTitle>Battery Saver is on for {site.name}</AlertTitle>
                            <AlertDescription>
                                {!site.shared || site.restoredOnLeave
                                    ? <>Battery Saver is holding your Powerwall charge. Deleting your account turns it off and
                                        restores your backup reserve to {site.batterySaverReserve}%.</>
                                    : <>Battery Saver is holding your Powerwall charge. It keeps running for the other members while another member can restore the reserve.</>}
                            </AlertDescription>
                        </Alert>
                    ))}
                    <SectionCard title="What gets deleted" bodyClassName="space-y-4 text-sm">
                        {sites.length === 0 && (
                            <p>Your Grid Squirrel account and the Tesla sign-in details stored with it. No homes are currently visible to this account.</p>
                        )}
                        <p>Deleting your account disconnects your AI apps and revokes your integration tokens. It also removes any calendars you added and their upcoming trips, including on homes other members keep.</p>
                        {soleSites.length > 0 && (
                            <>
                                <p>Your Grid Squirrel account and these sites, with their history, rate plans, Battery Saver settings and TRMNL connections:</p>
                                <ul className="list-disc space-y-1 pl-5">
                                    {soleSites.map(site => <li key={site.id}>{site.name}</li>)}
                                </ul>
                            </>
                        )}
                        {sharedSites.length > 0 && (
                            <>
                                <p>Your membership on these shared sites and any TRMNL display you connected. Shared homes and their history stay available to the other members.</p>
                                <ul className="list-disc space-y-1 pl-5">
                                    {sharedSites.map(site => (
                                        <li key={site.id}>{site.name} is shared.{site.otherMembers.length > 0 && ` Also has access: ${site.otherMembers.join(', ')}`}</li>
                                    ))}
                                </ul>
                            </>
                        )}
                    </SectionCard>
                    <SectionCard title="Your data and connected apps" bodyClassName="space-y-4 text-sm">
                        <p>Your Powerwall and your Tesla account keep working as they do now.</p>
                        <p>After safety checks, we remove your account and any home where you’re the last member, including homes temporarily hidden from you.
                            Archive cleanup follows separately. Our target is seven days. Backup copies and service logs may remain until they expire.</p>
                        <DeletionDataNotice />
                        <p>If you use TRMNL, remove the Grid Squirrel plugin in TRMNL. It stops receiving data once your account is deleted.</p>
                        <p>Creating a new account later won’t restore deleted history.</p>
                    </SectionCard>
                </div>
            </AccountDeleteForm>
        </PageShell>
    );
});
