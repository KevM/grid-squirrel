import type { Metadata } from 'next';
import { cookies, headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { EmailSignInForm } from '@/components/auth/EmailSignInForm';
import { PasskeyList } from '@/components/auth/PasskeyList';
import { SignInRequired } from '@/components/auth/SignInRequired';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { PageShell } from '@/components/ui/PageShell';
import { PageHeader } from '@/components/ui/PageHeader';
import { SectionCard } from '@/components/ui/SectionCard';
import { readConnectNotice } from '@/lib/accounts/connect-notice-cookie';
import { connectRefusalMessage } from '@/lib/accounts/provider-connect';
import { listPasskeySummaries } from '@/lib/accounts/passkey-repo';
import { passkeysAvailableForHost } from '@/lib/accounts/webauthn-config';
import { accountsSignInEnabled } from '@/lib/accounts/accounts-flag';
import { getCurrentUser } from '@/lib/auth-checks';
import { BRAND_NAME } from '@/lib/brand';
import { logSessionRejection, observePage } from '@/lib/observability';
import { resolveReauthReason } from '@/lib/reauth';
import { UserRepo } from '@/lib/user-repo';
import { safeCallbackPath } from '@/lib/web-session';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
    title: `Sign-in and email | ${BRAND_NAME}`,
    robots: { index: false, follow: false },
};

export default observePage('/account', async function AccountPage({ searchParams }: { searchParams?: Promise<{ callback?: string }> } = {}) {
    if (!accountsSignInEnabled()) notFound();

    // A session is enough here: an account with no Tesla connection can still manage how it signs in.
    const reason = await resolveReauthReason({ requireTesla: false, requireEmail: false });
    if (reason) {
        if (reason === 'signed-out') logSessionRejection('missing-cookie');
        return <SignInRequired reason={reason} callbackPath="/account" />;
    }

    const callback = safeCallbackPath((await searchParams)?.callback) ?? undefined;
    const currentUser = await getCurrentUser();
    const user = currentUser ? await new UserRepo().getById(currentUser.id) : null;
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

    const confirmedEmail = user.email_verified_at ? user.email : null;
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
            <PageHeader title="Sign-in and email" density="compact" className="mb-6" />

            {noticeMessage ? (
                <Alert variant="danger" role="alert" className="mb-6">
                    <AlertTitle>Tesla account not connected</AlertTitle>
                    <AlertDescription>{noticeMessage}</AlertDescription>
                </Alert>
            ) : null}

            <SectionCard
                title={confirmedEmail ? 'Change email' : 'Confirm your email'}
                description={confirmedEmail
                    ? 'We email a code to the new address. Your sign-in email changes once you enter it.'
                    : 'Confirm an email address so you can sign in with a code.'}
                bodyClassName="space-y-4"
            >
                <div>
                    <h2 className="text-sm font-medium text-muted-foreground">Sign-in email</h2>
                    {confirmedEmail
                        ? <p className="text-sm text-foreground">{confirmedEmail}</p>
                        : <p className="text-sm italic text-foreground">No confirmed email yet</p>}
                </div>
                <EmailSignInForm purpose="email_change" callback={callback} prefillEmail={confirmedEmail ? '' : user.tesla_email ?? ''} />
            </SectionCard>

            {passkeys ? (
                <SectionCard
                    className="mt-6"
                    title="Passkeys"
                    description="Sign in with Face ID, Touch ID or your device's screen lock instead of waiting for an email."
                >
                    <PasskeyList initialPasskeys={passkeys} />
                </SectionCard>
            ) : null}

            <SectionCard className="mt-6" title="Sign out">
                <form action="/logout" method="POST">
                    <Button type="submit" variant="outline">Sign out</Button>
                </form>
            </SectionCard>
        </PageShell>
    );
});
