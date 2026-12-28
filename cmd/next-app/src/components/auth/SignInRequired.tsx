import type { JSX } from 'react';
import { TeslaConsentNote } from '@/components/brand/TeslaConsentNote';
import { Button } from '@/components/ui/Button';
import { PageShell } from '@/components/ui/PageShell';
import { SectionCard } from '@/components/ui/SectionCard';
import { accountsSignInEnabled } from '@/lib/accounts/accounts-flag';
import type { ReauthReason } from '@/lib/reauth-reason';

interface SignInRequiredProps {
    reason: ReauthReason;
    callbackPath: string;
    /** Whether accounts sign-in is on. Client renders cannot read the env, so the server passes it down. */
    accountsOn?: boolean;
}

const messages: Record<ReauthReason, { title: string; body: string }> = {
    'signed-out': {
        title: 'Sign in to continue',
        body: 'Sign in with your Tesla account to see your Powerwall.',
    },
    'session-expired': {
        title: 'Your session expired',
        body: 'Sign in to continue.',
    },
    'tesla-reconnect': {
        title: 'Reconnect Tesla',
        body: 'Grid Squirrel lost access to your Tesla account. Sign in with Tesla to reconnect and continue.',
    },
    'email-unconfirmed': {
        title: 'Confirm your email',
        body: "Confirm an email address to keep using Grid Squirrel. We'll send you a code.",
    },
    'tesla-connect': {
        title: 'Connect Tesla',
        body: 'Connect your Tesla account so Grid Squirrel can see your Powerwall.',
    },
};

export function SignInRequired({ reason, callbackPath, accountsOn = accountsSignInEnabled() }: SignInRequiredProps): JSX.Element {
    const reconnect = accountsOn && reason === 'tesla-reconnect';
    const message = messages[reason];
    const body = reconnect
        ? 'Reconnect your Tesla account so Grid Squirrel can update your Powerwall readings.'
        : accountsOn && reason === 'signed-out' ? 'Sign in to manage your account.' : message.body;
    const teslaAction = reconnect ? 'Reconnect Tesla' : reason === 'tesla-connect' ? 'Connect Tesla' : 'Sign in with Tesla';
    const callback = encodeURIComponent(callbackPath);
    const confirmEmail = reason === 'email-unconfirmed';
    // The two gate screens each have one action of their own; other sign-ins can use account sign-in when the switch is on.
    const showAccountSignIn = accountsOn && (reason === 'signed-out' || reason === 'session-expired');
    // Signed out or expired with the switch on: account sign-in is the way in, so the Tesla button is hidden.
    const showTesla = !confirmEmail && !(accountsOn && (reason === 'signed-out' || reason === 'session-expired'));
    // Only a stale session (expired, or Tesla disconnected) has a cookie for sign-out to clear.
    const showSignOut = reason !== 'signed-out';

    return (
        <PageShell maxWidth="md" data-sign-in-required>
            <SectionCard bodyClassName="space-y-6">
                <div className="space-y-2">
                    <h1 className="text-xl font-semibold leading-tight tracking-tight text-foreground">{message.title}</h1>
                    <p className="text-sm text-foreground">
                        {body}
                    </p>
                </div>
                <div className="space-y-2">
                    {showAccountSignIn && (
                        <a tabIndex={0} href={`/sign-in?callback=${callback}`} className="block">
                            <Button renderAs="span">Sign in</Button>
                        </a>
                    )}
                    {confirmEmail && (
                        <a tabIndex={0} href={`/account?callback=${callback}`} className="block">
                            <Button renderAs="span">Confirm email</Button>
                        </a>
                    )}
                    {showTesla && (
                        <>
                            <a tabIndex={0} href={`/login?callback=${callback}`} className="block" aria-describedby="tesla-consent-note">
                                <Button renderAs="span">{teslaAction}</Button>
                            </a>
                            <TeslaConsentNote id="tesla-consent-note" />
                        </>
                    )}
                </div>
                {showSignOut && (
                    <form method="post" action="/logout">
                        <Button type="submit" variant="outline">Sign out</Button>
                    </form>
                )}
            </SectionCard>
        </PageShell>
    );
}
