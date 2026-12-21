import { sameSitePath } from '@/lib/safe-path';
import type { Metadata } from 'next';
import Link from 'next/link';
import { PageShell } from '@/components/ui/PageShell';
import { PageHeader } from '@/components/ui/PageHeader';
import { Button } from '@/components/ui/Button';
import { P } from '@/components/ui/Typography';
import { resolveOAuthClient } from '@/lib/oauth/client-resolver';
import { isRegisteredRedirectUri, validateRedirectUri } from '@/lib/oauth/validation';
import { TeslaConsentNote } from '@/components/brand/TeslaConsentNote';
import { BRAND_NAME } from '@/lib/brand';
import { accountsSignInEnabled } from '@/lib/accounts/accounts-flag';
import { getCurrentUser } from '@/lib/auth-checks';

export const metadata: Metadata = { title: `No Powerwall Access | ${BRAND_NAME}` };

async function resolveOAuthCancelUrl(callback: string | undefined): Promise<{
    retryHref: string;
    cancelHref: string | null;
    continueHref?: string;
} | null> {
    if (!callback || !callback.startsWith('/oauth/authorize?')) {
        return null;
    }

    const retryHref = `/login?switch_account=1&callback=${encodeURIComponent(callback)}`;
    try {
        const parsed = new URL(callback, 'https://pwusage.invalid');
        const clientId = parsed.searchParams.get('client_id')?.trim() ?? '';
        const rawRedirectUri = parsed.searchParams.get('redirect_uri')?.trim() ?? '';
        const state = parsed.searchParams.get('state');

        if (!clientId || !rawRedirectUri) {
            return { retryHref, cancelHref: null };
        }
        const checkedUri = validateRedirectUri(rawRedirectUri);
        if (!checkedUri.ok) {
            return { retryHref, cancelHref: null };
        }
        const client = await resolveOAuthClient(clientId);
        if (!client || !isRegisteredRedirectUri(client.redirectUris, checkedUri.uri)) {
            return { retryHref, cancelHref: null };
        }
        const cancelTarget = new URL(checkedUri.uri);
        cancelTarget.searchParams.set('error', 'access_denied');
        if (state) cancelTarget.searchParams.set('state', state);
        return { retryHref, cancelHref: cancelTarget.href, continueHref: callback };
    } catch {
        return { retryHref, cancelHref: null };
    }
}

export default async function NoSitesPage({
    searchParams,
}: {
    searchParams: Promise<{ reason?: string; callback?: string }>;
}) {
    const { reason, callback } = await searchParams;
    const oauthActions = await resolveOAuthCancelUrl(sameSitePath(callback) ?? undefined);
    // A signed-in visitor with the accounts switch on is connecting another Tesla account, not signing in.
    const signedIn = (accountsSignInEnabled() || reason === 'archive-pending') && (await getCurrentUser()) !== null;
    const connectsDifferentAccount = accountsSignInEnabled() && signedIn;
    // After an AI-app sign-in, sign-out returns the visitor to that sign-in, so the app flow can resume.
    const signInCallback = oauthActions && callback ? `/sign-in?callback=${encodeURIComponent(callback)}` : undefined;
    // That account is never empty, so a second Tesla connect could only end in a refusal: offer sign-out and delete.
    const signedInNotice = (next?: string) => (
        <>
            <P>Your account is already connected to a Tesla account with no energy sites. Sign out to use a different account, or delete this one.</P>
            <div className="flex flex-wrap items-center gap-4">
                <form method="post" action="/logout">
                    {next && <input type="hidden" name="next" value={next} />}
                    <Button type="submit" variant="outline">Sign out</Button>
                </form>
                <Link tabIndex={0} href="/account-delete" prefetch={false} className="text-primary underline">Delete your account</Link>
            </div>
        </>
    );
    const cancelLink = oauthActions?.cancelHref ? (
        <a tabIndex={0} href={oauthActions.cancelHref} className="text-sm text-muted-foreground underline">
            Cancel and return to app
        </a>
    ) : null;
    const otherTeslaLinkText = 'Sign in with another Tesla account';

    if (reason === 'archive-pending') {
        return (
            <PageShell maxWidth="lg">
                <PageHeader title="Home connection paused" titleTag="h1" />
                <P>We’re still deleting the previous energy history for a Tesla home. Try connecting again later, after deletion is verified. Other connected homes are still available.</P>
                <Link tabIndex={0} href={oauthActions?.retryHref ?? '/login'} prefetch={false} className="text-primary underline">Try connecting again</Link>
                {signedIn && <Link tabIndex={0} href={oauthActions?.continueHref ?? '/'} prefetch={false} className="text-primary underline">
                    {oauthActions?.continueHref ? 'Continue authorization' : 'Continue to Grid Squirrel'}
                </Link>}
                {cancelLink}
            </PageShell>
        );
    }

    // A brand-new Tesla account with no energy products is never stored, so it
    // has no session; say so plainly instead of "no longer has access".
    if (reason === 'no-products') {
        return (
            <PageShell maxWidth="lg">
                <PageHeader title="No Powerwall yet" titleTag="h1" />
                <P>Tesla sign-in succeeded, but this account has no Powerwall or other Tesla Energy site yet. We have not saved anything about this account.</P>
                <P>When you add a Powerwall, sign in again and your energy site will appear automatically.</P>
                {oauthActions && connectsDifferentAccount ? (
                    <>
                        {signedInNotice(signInCallback)}
                        {cancelLink}
                    </>
                ) : oauthActions ? (
                    <div className="flex flex-wrap items-center gap-4 pt-2">
                        <Link tabIndex={0} href={oauthActions.retryHref} className="underline">Try a different Tesla account</Link>
                        {cancelLink}
                    </div>
                ) : connectsDifferentAccount ? signedInNotice() : (
                    <div className="space-y-1">
                        <Link tabIndex={0} href="/login" className="underline" aria-describedby="tesla-consent-note">{otherTeslaLinkText}</Link>
                        <TeslaConsentNote id="tesla-consent-note" />
                    </div>
                )}
            </PageShell>
        );
    }
    return (
        <PageShell maxWidth="lg">
            <PageHeader title="No Powerwall access" titleTag="h1" />
            <P>Tesla sign-in succeeded, but this account no longer has access to a Powerwall site.</P>
            <P>If someone removed your access in Tesla, ask them to add you again. Then sign in to Grid Squirrel.</P>
            {oauthActions && connectsDifferentAccount ? (
                <>
                    {signedInNotice(signInCallback)}
                    {cancelLink}
                </>
            ) : oauthActions ? (
                <div className="flex flex-wrap items-center gap-4 pt-2">
                    <Link tabIndex={0} href={oauthActions.retryHref} className="underline">Try a different Tesla account</Link>
                    {cancelLink}
                </div>
            ) : connectsDifferentAccount ? signedInNotice() : (
                <div className="space-y-1">
                    <Link tabIndex={0} href="/login" className="underline" aria-describedby="tesla-consent-note">{otherTeslaLinkText}</Link>
                    <TeslaConsentNote id="tesla-consent-note" />
                </div>
            )}
            {!connectsDifferentAccount && <P className="text-sm text-muted-foreground">
                Not planning to use Grid Squirrel? <Link tabIndex={0} href="/login?callback=/account-delete" prefetch={false} className="text-primary underline">Delete your account</Link>.
            </P>}
        </PageShell>
    );
}
