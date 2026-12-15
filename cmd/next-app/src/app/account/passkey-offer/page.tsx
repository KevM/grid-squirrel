import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { PasskeyOffer } from '@/components/auth/PasskeyOffer';
import { SignInRequired } from '@/components/auth/SignInRequired';
import { safeNextPath } from '@/components/auth/copy';
import { PageShell } from '@/components/ui/PageShell';
import { SectionCard } from '@/components/ui/SectionCard';
import { passkeysAvailableForHost } from '@/lib/accounts/webauthn-config';
import { BRAND_NAME } from '@/lib/brand';
import { resolveReauthReason } from '@/lib/reauth';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
    title: `Use a passkey | ${BRAND_NAME}`,
    robots: { index: false, follow: false },
};

export default async function PasskeyOfferPage({
    searchParams,
}: {
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    if (!passkeysAvailableForHost((await headers()).get('host'))) notFound();

    const raw = await searchParams;
    const next = safeNextPath(Array.isArray(raw.next) ? raw.next[0] : raw.next);

    const reason = await resolveReauthReason({ requireTesla: false, requireEmail: false });
    if (reason) return <SignInRequired reason={reason} callbackPath="/account" />;

    return (
        <PageShell maxWidth="md">
            <SectionCard bodyClassName="space-y-6">
                <div className="space-y-2">
                    <h1 className="text-xl font-semibold leading-tight tracking-tight text-foreground">Use Face ID or Touch ID next time?</h1>
                    <p className="text-sm text-foreground">A passkey signs you in on this device without waiting for an email.</p>
                </div>
                <PasskeyOffer next={next} />
            </SectionCard>
        </PageShell>
    );
}
