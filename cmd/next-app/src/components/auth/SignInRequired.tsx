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
}

const messages: Record<ReauthReason, { title: string; body: string }> = {
    'signed-out': {
        title: 'Sign in to continue',
        body: 'Sign in with your Tesla account to see your Powerwall.',
    },
    'session-expired': {
        title: 'Your session expired',
        body: 'Your session expired. Sign in to continue.',
    },
    'tesla-reconnect': {
        title: 'Reconnect Tesla',
        body: 'Grid Squirrel lost access to your Tesla account. Sign in with Tesla to reconnect and continue.',
    },
    // Placeholder copy; Task 2 replaces these with the gate screens.
    'email-unconfirmed': {
        title: 'Reconnect Tesla',
        body: 'Grid Squirrel lost access to your Tesla account. Sign in with Tesla to reconnect and continue.',
    },
    'tesla-connect': {
        title: 'Reconnect Tesla',
        body: 'Grid Squirrel lost access to your Tesla account. Sign in with Tesla to reconnect and continue.',
    },
};

export function SignInRequired({ reason, callbackPath }: SignInRequiredProps): JSX.Element {
    const message = messages[reason];
    const callback = encodeURIComponent(callbackPath);
    // A Tesla reconnect needs Tesla; any other sign-in can use email when the switch is on.
    const showEmail = accountsSignInEnabled() && reason !== 'tesla-reconnect';
    // Only a stale session (expired, or Tesla disconnected) has a cookie for sign-out to clear.
    const showSignOut = reason !== 'signed-out';

    return (
        <PageShell maxWidth="md" data-sign-in-required>
            <SectionCard bodyClassName="space-y-6">
                <div className="space-y-2">
                    <h1 className="text-xl font-semibold leading-tight tracking-tight text-foreground">{message.title}</h1>
                    <p className="text-sm text-foreground">
                        {showEmail && reason === 'signed-out' ? 'Sign in to manage your account.' : message.body}
                    </p>
                </div>
                <div className="space-y-2">
                    {showEmail && (
                        <a tabIndex={0} href={`/sign-in?callback=${callback}`} className="block">
                            <Button renderAs="span">Sign in with email</Button>
                        </a>
                    )}
                    <a tabIndex={0} href={`/login?callback=${callback}`} className="block" aria-describedby="tesla-consent-note">
                        <Button renderAs="span">Sign in with Tesla</Button>
                    </a>
                    <TeslaConsentNote id="tesla-consent-note" />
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
