import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { EmailLinkConfirm } from '@/components/auth/EmailLinkConfirm';
import { PageShell } from '@/components/ui/PageShell';
import { SectionCard } from '@/components/ui/SectionCard';
import { accountsSignInEnabled } from '@/lib/accounts/accounts-flag';
import { BRAND_NAME } from '@/lib/brand';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
    title: `Sign in | ${BRAND_NAME}`,
    robots: { index: false, follow: false },
};

export default async function SignInLinkPage({
    searchParams,
}: {
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    if (!accountsSignInEnabled()) notFound();

    const raw = await searchParams;
    const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);
    const challengeId = first(raw.c);
    const token = first(raw.t);
    const purpose = first(raw.p);

    if (!challengeId || !token) {
        return (
            <PageShell maxWidth="md">
                <SectionCard bodyClassName="space-y-4">
                    <h1 className="text-xl font-semibold leading-tight tracking-tight text-foreground">This link isn&apos;t valid</h1>
                    <p className="text-sm text-foreground">Send a new sign-in code and try again.</p>
                    <Link href="/sign-in" tabIndex={0} className="text-sm font-medium text-primary underline">Back to sign in</Link>
                </SectionCard>
            </PageShell>
        );
    }

    const changing = purpose === 'change';
    return (
        <PageShell maxWidth="md">
            <SectionCard bodyClassName="space-y-6">
                <div className="space-y-2">
                    <h1 className="text-xl font-semibold leading-tight tracking-tight text-foreground">
                        {changing ? 'Confirm your new email' : 'Confirm sign-in'}
                    </h1>
                    <p className="text-sm text-foreground">
                        {changing ? 'Press the button to make this your sign-in email.' : 'Press the button to finish signing in on this device.'}
                    </p>
                </div>
                <EmailLinkConfirm challengeId={challengeId} token={token} purpose={purpose} />
            </SectionCard>
        </PageShell>
    );
}
