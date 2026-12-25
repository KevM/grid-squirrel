import { socialMetadata } from '@/lib/social-metadata';
import type { Metadata } from 'next';
import { SignOutLanding } from '@/components/auth/SignOutLanding';
import { prefersPasskey, SIGNED_OUT } from '@/lib/accounts/passkey-preference';
import { hasValidSession } from '@/lib/auth-checks';
import { cookies, headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { EmailSignInForm } from '@/components/auth/EmailSignInForm';
import { PageShell } from '@/components/ui/PageShell';
import { SectionCard } from '@/components/ui/SectionCard';
import { passkeysAvailableForHost } from '@/lib/accounts/webauthn-config';
import { accountsSignInEnabled } from '@/lib/accounts/accounts-flag';
import { BRAND_NAME } from '@/lib/brand';
import { safeCallbackPath } from '@/lib/web-session';

export const dynamic = 'force-dynamic';

const title = `Sign in | ${BRAND_NAME}`;
const description = 'Sign in to Grid Squirrel with an email code or a passkey to view your home’s energy use and bill.';

export const metadata: Metadata = { title, description, ...socialMetadata({ title, description }) };

export default async function SignInPage({
    searchParams,
}: {
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    if (!accountsSignInEnabled()) notFound();

    const raw = await searchParams;
    const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);
    const callback = safeCallbackPath(first(raw.callback)) ?? undefined;
    const email = first(raw.email) ?? '';

    const passkeysAvailable = passkeysAvailableForHost((await headers()).get('host'));
    const cookieStore = await cookies();
    const autoPrompt = passkeysAvailable && !email && first(raw.method) !== 'email' && prefersPasskey(cookieStore)
        && !(await hasValidSession());

    return (
        <PageShell maxWidth="md">
            <SectionCard bodyClassName="space-y-6">
                <div className="space-y-2">
                    <h1 className="text-xl font-semibold leading-tight tracking-tight text-foreground">Sign in</h1>
                    <p className="text-sm text-foreground">We&apos;ll email you a code. No password needed.</p>
                </div>
                <EmailSignInForm callback={callback} prefillEmail={email} passkeysAvailable={passkeysAvailable} autoPrompt={autoPrompt} />
                {cookieStore.get(SIGNED_OUT)?.value === 'true' && <SignOutLanding />}
            </SectionCard>
        </PageShell>
    );
}
