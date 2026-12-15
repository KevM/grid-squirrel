import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { EmailSignInForm } from '@/components/auth/EmailSignInForm';
import { SignInRequired } from '@/components/auth/SignInRequired';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { PageShell } from '@/components/ui/PageShell';
import { PageHeader } from '@/components/ui/PageHeader';
import { SectionCard } from '@/components/ui/SectionCard';
import { accountsSignInEnabled } from '@/lib/accounts/accounts-flag';
import { getCurrentUser } from '@/lib/auth-checks';
import { BRAND_NAME } from '@/lib/brand';
import { logSessionRejection, observePage } from '@/lib/observability';
import { resolveReauthReason } from '@/lib/reauth';
import { UserRepo } from '@/lib/user-repo';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = { title: `Sign-in and email | ${BRAND_NAME}` };

export default observePage('/account', async function AccountPage() {
    if (!accountsSignInEnabled()) notFound();

    // A session is enough here: an account with no Tesla connection can still manage how it signs in.
    const reason = await resolveReauthReason({ requireTesla: false });
    if (reason) {
        if (reason === 'signed-out') logSessionRejection('missing-cookie');
        return <SignInRequired reason={reason} callbackPath="/account" />;
    }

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

    return (
        <PageShell maxWidth="md">
            <PageHeader title="Sign-in and email" density="compact" className="mb-6" />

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
                <EmailSignInForm purpose="email_change" prefillEmail={confirmedEmail ? '' : user.tesla_email ?? ''} />
            </SectionCard>

            {/* The passkey section goes here (Task 11). */}

            <SectionCard className="mt-6" title="Sign out">
                <form action="/logout" method="POST">
                    <Button type="submit" variant="outline">Sign out</Button>
                </form>
            </SectionCard>
        </PageShell>
    );
});
