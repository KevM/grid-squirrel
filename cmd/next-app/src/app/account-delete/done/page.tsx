import type { Metadata } from 'next';
import Link from 'next/link';
import { Button } from '@/components/ui/Button';
import { PageHeader } from '@/components/ui/PageHeader';
import { PageShell } from '@/components/ui/PageShell';
import { SectionCard } from '@/components/ui/SectionCard';
import { getAppBaseUrl } from '@/lib/url-utils';
import { BRAND_NAME, TRANSITION_COPY } from '@/lib/brand';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
    title: `Account Deleted | ${BRAND_NAME}`,
    robots: { index: false, follow: false },
};

function teslaRevokeUrl(): string | null {
    const clientId = process.env.PUBLIC_TESLA_OAUTH_CLIENT_ID?.trim();
    if (!clientId) return null;
    const params = new URLSearchParams({
        revoke_client_id: clientId,
        back_url: `${getAppBaseUrl()}/account-delete/done`,
    });
    return `https://auth.tesla.com/user/revoke/consent?${params}`;
}

// Public on purpose: the session is gone by the time this renders, so it cannot tell
// whether a deletion really happened. It stays general and shows no account details.
// `reason=no-account` comes from a signed-out deletion whose Tesla login has no account.
export default async function AccountDeleteDonePage({ searchParams }: { searchParams: Promise<{ reason?: string | string[] }> }) {
    const noAccount = (await searchParams).reason === 'no-account';
    const revokeUrl = teslaRevokeUrl();
    return (
        <PageShell maxWidth="lg">
            <PageHeader
                title={noAccount ? 'Nothing to Delete' : 'Account Deleted'}
                description={noAccount
                    ? "There's no Grid Squirrel account for this Tesla login, so there's nothing to delete."
                    : 'Your Grid Squirrel account has been deleted.'}
                className="mb-6"
            />
            <div className="space-y-6">
                <SectionCard title="Optional: remove Grid Squirrel from your Tesla account" bodyClassName="space-y-4 text-sm">
                    <p>Grid Squirrel no longer has your Tesla sign-in details, but your Tesla account may still list Grid Squirrel as an app you approved. {TRANSITION_COPY.teslaAppListing} You can remove it at any time.</p>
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
                        <p>Backups can keep deleted data for up to about 8 weeks, until they expire.</p>
                        <p>If you use the iPhone app, its saved data clears the next time it opens. Any solar layout saved to your private iCloud stays there until you remove it in your iPhone&apos;s iCloud settings.</p>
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
