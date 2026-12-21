import Link from 'next/link';
import { notFound } from 'next/navigation';
import { SignInRequired } from '@/components/auth/SignInRequired';
import { SupportAccess } from '@/components/support-access';
import { PageHeader } from '@/components/ui/PageHeader';
import { PageShell } from '@/components/ui/PageShell';
import { accountsSignInEnabled } from '@/lib/accounts/accounts-flag';
import { getAuthorizedSites } from '@/lib/auth-checks';
import { observePage } from '@/lib/observability';
import { resolveReauthReason } from '@/lib/reauth';

export const dynamic = 'force-dynamic';

export default observePage('/account/support-access', async function SupportAccessPage() {
    if (!accountsSignInEnabled()) notFound();
    const reason = await resolveReauthReason({ requireTesla: false, requireEmail: false });
    if (reason) return <SignInRequired reason={reason} callbackPath="/account/support-access" />;
    const sites = await getAuthorizedSites();
    const names = sites.map(site => (site.name ?? '').trim().replace(/\s+/g, ' ').toLowerCase());
    const distinguish = sites.length > 1 && (names.includes('') || new Set(names).size !== sites.length);
    // Keep numbering consistent across reloads even when the query order changes.
    const homes = distinguish ? [...sites].sort((a, b) => a.id.localeCompare(b.id)) : sites;
    return (
        <PageShell maxWidth="md">
            <PageHeader title="Support access" density="compact" className="mb-4" />
            <Link href="/account/support-history" tabIndex={0} prefetch={false} className="mb-6 inline-block underline">
                View my support access history
            </Link>
            {sites.length === 0 && <p>You have no homes to manage.</p>}
            {homes.map(({ id, name }, index) => {
                const label = name?.trim();
                const home = distinguish
                    ? [`Home ${index + 1}`, label].filter(Boolean).join(' — ')
                    : label || 'Your home';
                return <SupportAccess key={id} siteId={id} home={home} showDashboard={distinguish} />;
            })}
        </PageShell>
    );
});
