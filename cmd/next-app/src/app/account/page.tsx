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
import { readConnectNotice, type ConnectNotice } from '@/lib/accounts/connect-notice-cookie';
import { connectRefusalMessage } from '@/lib/accounts/provider-connect';
import { listPasskeySummaries } from '@/lib/accounts/passkey-repo';
import { passkeysAvailableForHost } from '@/lib/accounts/webauthn-config';
import { accountsSignInEnabled } from '@/lib/accounts/accounts-flag';
import { TESLA_SETTINGS_PATH } from '@/lib/site-settings';
import { getCurrentUser, getDefaultSiteId, isUserAdmin } from '@/lib/auth-checks';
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

export default observePage('/account', async function AccountPage({ searchParams }: { searchParams?: Promise<{ callback?: string; section?: string }> }) {
    if (!accountsSignInEnabled()) notFound();

    const params = await searchParams;
    const teslaOnly = params?.section === 'tesla';
    // A session is enough here: an account with no Tesla connection can still manage how it signs in.
    const reason = await resolveReauthReason({ requireTesla: false, requireEmail: false });
    if (reason) {
        if (reason === 'signed-out') logSessionRejection('missing-cookie');
        return <SignInRequired reason={reason} callbackPath={teslaOnly ? TESLA_SETTINGS_PATH : '/account'} />;
    }

    const callback = safeCallbackPath(params?.callback) ?? undefined;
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

    // A Tesla callback returns to /account. Keep its notice and recovery controls
    // together, including for members who cannot reach a home's settings yet.
    const notice = readConnectNotice(await cookies());
    const needsRecovery = !teslaOnly && (notice !== null || !(await getDefaultSiteId()));
    let teslaSection = null;
    if (teslaOnly || needsRecovery) {
        const app = parseTeslaAppId(user.connection_client) ?? LEGACY_TESLA_APP;
        const connection = await loadTeslaConnection(user.id, { connectionClient: async () => app });
        const disconnected = connection.state === 'not_connected' && Boolean(user.tesla_disconnected_at);
        teslaSection = (
            <TeslaConnectionSection
                connection={connection}
                {...connectionFeedback(notice)}
                disconnected={disconnected}
                revokeUrl={connection.state === 'connected' || disconnected ? teslaRevokeConsentUrl(app, TESLA_SETTINGS_PATH) : null}
            />
        );
    }
    if (teslaOnly) {
        return (
            <PageShell maxWidth="md">
                <PageHeader title="Tesla Powerwall" density="compact" className="mb-6" />
                {teslaSection}
            </PageShell>
        );
    }

    const isAdmin = await isUserAdmin();
    const passkeys = passkeysAvailableForHost((await headers()).get('host'))
        ? (await listPasskeySummaries(user.id)).map(passkey => ({
            id: passkey.id,
            createdAt: passkey.createdAt.toISOString(),
            lastUsedAt: passkey.lastUsedAt?.toISOString() ?? null,
        }))
        : null;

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

            {teslaSection ?? (
                <Link tabIndex={0} href={TESLA_SETTINGS_PATH} prefetch={false} className="text-sm text-primary underline">
                    Manage energy systems
                </Link>
            )}
            <AccountDetailsSection user={user} callback={callback} />
            <SecuritySection passkeys={passkeys} />
            <DangerZoneSection />
        </PageShell>
    );
});

function connectionFeedback(notice: ConnectNotice | null) {
    if (!notice) return {};
    switch (notice.reason) {
        case 'connected':
        case 'connected_no_products':
        case 'no_energy_products':
            return { result: notice.reason };
        case 'identity_conflict':
            return { noticeMessage: "We couldn't connect this Tesla account. Contact support for help." };
        default:
            return { noticeMessage: connectRefusalMessage({ kind: 'refuse', reason: notice.reason, maskedEmail: notice.maskedEmail }) };
    }
}
