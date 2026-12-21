import Link from 'next/link';
import type { Metadata } from 'next';
import { cookies, headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { AccountDetailsSection, DangerZoneSection, SecuritySection, TeslaConnectionSection } from '@/components/account/AccountSections';
import { loadTeslaConnection } from '@/lib/accounts/tesla-connection-view';
import { LEGACY_TESLA_APP, parseTeslaAppId } from '@/lib/tesla-apps';
import { teslaRevokeConsentUrl } from '@/lib/tesla-revoke-url';
import { SignInRequired } from '@/components/auth/SignInRequired';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { PageShell } from '@/components/ui/PageShell';
import { PageHeader } from '@/components/ui/PageHeader';
import { readConnectNotice } from '@/lib/accounts/connect-notice-cookie';
import { connectRefusalMessage } from '@/lib/accounts/provider-connect';
import { listPasskeySummaries } from '@/lib/accounts/passkey-repo';
import { passkeysAvailableForHost } from '@/lib/accounts/webauthn-config';
import { accountsSignInEnabled } from '@/lib/accounts/accounts-flag';
import { getCurrentUser, isUserAdmin } from '@/lib/auth-checks';
import { BRAND_NAME } from '@/lib/brand';
import { logSessionRejection, observePage } from '@/lib/observability';
import { resolveReauthReason } from '@/lib/reauth';
import { UserRepo } from '@/lib/user-repo';
import { safeCallbackPath } from '@/lib/web-session';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
    title: `Account | ${BRAND_NAME}`,
    robots: { index: false, follow: false },
};

export default observePage('/account', async function AccountPage({ searchParams }: { searchParams?: Promise<{ callback?: string }> }) {
    if (!accountsSignInEnabled()) notFound();

    // A session is enough here: an account with no Tesla connection can still manage how it signs in.
    const reason = await resolveReauthReason({ requireTesla: false, requireEmail: false });
    if (reason) {
        if (reason === 'signed-out') logSessionRejection('missing-cookie');
        return <SignInRequired reason={reason} callbackPath="/account" />;
    }

    const callback = safeCallbackPath((await searchParams)?.callback) ?? undefined;
    const currentUser = await getCurrentUser();
    const user = currentUser ? await new UserRepo().getAccountDetails(currentUser.id) : null;
    if (!user) {
        return (
            <PageShell maxWidth="md">
                <Alert variant="danger">
                    <AlertTitle>Account unavailable</AlertTitle>
                    <AlertDescription>We couldn&apos;t find your account.</AlertDescription>
                </Alert>
            </PageShell>
        );
    }

    const app = parseTeslaAppId(user.connection_client) ?? LEGACY_TESLA_APP;
    const [isAdmin, connection] = await Promise.all([
        isUserAdmin(),
        loadTeslaConnection(user.id, {
            connectionClient: async () => app,
        }),
    ]);
    const disconnected = connection.state === 'not_connected' && Boolean(user.tesla_disconnected_at);
    const passkeys = passkeysAvailableForHost((await headers()).get('host'))
        ? (await listPasskeySummaries(user.id)).map(passkey => ({
            id: passkey.id,
            createdAt: passkey.createdAt.toISOString(),
            lastUsedAt: passkey.lastUsedAt?.toISOString() ?? null,
        }))
        : null;

    const notice = readConnectNotice(await cookies());
    const noticeMessage = !notice ? null
        : notice.reason === 'identity_conflict'
            ? "We couldn't connect this Tesla account. Contact support for help."
        : notice.reason === 'no_energy_products'
            ? 'Tesla sign-in succeeded, but this account has no Powerwall or other Tesla Energy site yet. We have not saved anything about this account.'
            : connectRefusalMessage({ kind: 'refuse', reason: notice.reason, maskedEmail: notice.maskedEmail });

    return (
        <PageShell maxWidth="md">
            <PageHeader
                title="Account"
                density="compact"
                className="mb-6"
                actions={isAdmin && (
                    <Link tabIndex={0} href="/admin" prefetch={false}>
                        <Button renderAs="span" size="sm">Admin dashboard</Button>
                    </Link>
                )}
            />

            <TeslaConnectionSection
                connection={connection}
                noticeMessage={noticeMessage}
                disconnected={disconnected}
                revokeUrl={connection.state === 'connected' || disconnected ? teslaRevokeConsentUrl(app, '/account') : null}
            />
            <AccountDetailsSection user={user} callback={callback} />
            <SecuritySection passkeys={passkeys} />
            <Link href="/account/support-access" tabIndex={0} prefetch={false} className="my-4 mr-4 inline-block underline">
                Manage support access
            </Link>
            <Link href="/account/support-history" tabIndex={0} prefetch={false} className="my-4 inline-block underline">
                Support access history
            </Link>
            <DangerZoneSection />
        </PageShell>
    );
});
