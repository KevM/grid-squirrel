import Link from 'next/link';
import { notFound } from 'next/navigation';
import { SignInRequired } from '@/components/auth/SignInRequired';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/Card';
import { PageHeader } from '@/components/ui/PageHeader';
import { PageShell } from '@/components/ui/PageShell';
import { accountsSignInEnabled } from '@/lib/accounts/accounts-flag';
import { getCurrentUser } from '@/lib/auth-checks';
import { logEvent, observePage } from '@/lib/observability';
import { resolveReauthReason } from '@/lib/reauth';
import { supportHistory } from '@/lib/support-access/audit';

export const dynamic = 'force-dynamic';

export default observePage('/account/support-history', async function SupportHistoryPage() {
    if (!accountsSignInEnabled()) notFound();
    const reason = await resolveReauthReason({ requireTesla: false });
    if (reason) return <SignInRequired reason={reason} callbackPath="/account/support-history" />;
    const user = await getCurrentUser();
    if (!user) notFound();

    const entries = await supportHistory(user.id).catch(() => {
        logEvent('error', 'support.history.failed', {});
        return null;
    });
    return (
        <PageShell maxWidth="md">
            <PageHeader title="Support access history" density="compact" className="mb-6" />
            <Link href="/account/support-access" tabIndex={0} prefetch={false} className="my-4 mr-4 inline-block underline">
                Manage support access for my homes
            </Link>
            {!entries && <p role="alert">We couldn’t load your history. Try again later.</p>}
            {entries?.length === 0 && <p>No support access has started for your homes.</p>}
            {entries?.map(({ home, reason, started, ended, categories }, index) => (
                <Card key={index} className="mb-4">
                    <CardHeader><CardTitle>{home}</CardTitle></CardHeader>
                    <CardContent>
                        <p>Reason — {reason}</p>
                        <p>Started — {started.toUTCString()}</p>
                        <p>{ended ? `Ended — ${ended.toUTCString()}` : 'Access is active'}</p>
                        <p>Data viewed — {categories.map(label => label === 'history_status' ? 'Archive status' : label).join(', ') || 'None'}</p>
                    </CardContent>
                </Card>
            ))}
        </PageShell>
    );
});
