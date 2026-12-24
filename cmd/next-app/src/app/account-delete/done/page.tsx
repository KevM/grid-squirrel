import { DeletionDataNotice } from '../deletion-data-notice';
import type { Metadata } from 'next';
import Link from 'next/link';
import { Button } from '@/components/ui/Button';
import { PageHeader } from '@/components/ui/PageHeader';
import { PageShell } from '@/components/ui/PageShell';
import { SectionCard } from '@/components/ui/SectionCard';
import { consentTeslaApp, parseTeslaAppId } from '@/lib/tesla-apps';
import { teslaRevokeConsentUrl } from '@/lib/tesla-revoke-url';
import { BRAND_NAME, TRANSITION_COPY } from '@/lib/brand';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
    title: `After Account Deletion | ${BRAND_NAME}`,
    robots: { index: false, follow: false },
};

// Public on purpose: the session is gone by the time this renders, so it cannot tell
// whether a deletion really happened. It stays general and shows no account details.
// `reason=no-account` comes from a signed-out deletion whose Tesla login has no account.
export default async function AccountDeleteDonePage({ searchParams }: {
    searchParams: Promise<{ reason?: string | string[]; app?: string | string[] }>;
}) {
    const { reason, app } = await searchParams;
    const noAccount = reason === 'no-account';
    const revokeUrl = teslaRevokeConsentUrl(parseTeslaAppId(app) ?? consentTeslaApp(), '/account-delete/done');
    return (
        <PageShell maxWidth="lg">
            <PageHeader
                title={noAccount ? 'Nothing to Delete' : 'After Account Deletion'}
                description={noAccount
                    ? "There's no Grid Squirrel account for this Tesla login, so there's nothing to delete."
                    : 'This page can’t verify deletion. Check the confirmation shown when you submitted your request.'}
                className="mb-6"
            />
            <div className="space-y-6">
                <SectionCard title="Optional: remove Grid Squirrel from your Tesla account" bodyClassName="space-y-4 text-sm">
                    <p>Your Tesla account may still list Grid Squirrel as an app you approved. {TRANSITION_COPY.teslaAppListing} You can remove it at any time.</p>
                    {revokeUrl ? (
                        <a tabIndex={0} href={revokeUrl}>
                            <Button renderAs="span" variant="outline">Remove Grid Squirrel from Tesla</Button>
                        </a>
                    ) : (
                        <p>You can do this in your Tesla account&apos;s third-party app settings.</p>
                    )}
                </SectionCard>
                {noAccount ? (
                    <p className="text-sm">
                        Questions? Visit the <Link tabIndex={0} href="/support" className="text-primary underline">support page</Link>.
                    </p>
                ) : (
                    <SectionCard title="What happens next" bodyClassName="space-y-4 text-sm">
                        <p>Archive cleanup is separate from account removal. Our target is seven days. Backup copies may remain until they expire.</p>
                        <DeletionDataNotice />
                        <p>If you use TRMNL, remove the Grid Squirrel plugin in TRMNL.</p>
                        <p>
                            Questions? Visit the <Link tabIndex={0} href="/support" className="text-primary underline">support page</Link>.
                        </p>
                    </SectionCard>
                )}
            </div>
        </PageShell>
    );
}
