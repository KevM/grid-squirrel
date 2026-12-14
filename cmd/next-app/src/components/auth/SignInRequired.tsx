import type { JSX } from 'react';
import { TeslaConsentNote } from '@/components/brand/TeslaConsentNote';
import { Button } from '@/components/ui/Button';
import { PageShell } from '@/components/ui/PageShell';
import { SectionCard } from '@/components/ui/SectionCard';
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
};

export function SignInRequired({ reason, callbackPath }: SignInRequiredProps): JSX.Element {
    const message = messages[reason];
    const loginHref = `/login?callback=${encodeURIComponent(callbackPath)}`;

    return (
        <PageShell maxWidth="md" data-sign-in-required>
            <SectionCard bodyClassName="space-y-6">
                <div className="space-y-2">
                    <h1 className="text-xl font-semibold leading-tight tracking-tight text-foreground">{message.title}</h1>
                    <p className="text-sm text-foreground">{message.body}</p>
                </div>
                <div className="space-y-2">
                    <a tabIndex={0} href={loginHref} className="block" aria-describedby="tesla-consent-note">
                        <Button renderAs="span">Sign in with Tesla</Button>
                    </a>
                    <TeslaConsentNote id="tesla-consent-note" />
                </div>
                <form method="post" action="/logout">
                    <Button type="submit" variant="outline">Sign out</Button>
                </form>
            </SectionCard>
        </PageShell>
    );
}
