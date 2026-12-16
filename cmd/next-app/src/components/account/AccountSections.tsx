import Image from 'next/image';
import Link from 'next/link';
import { EmailSignInForm } from '@/components/auth/EmailSignInForm';
import { PasskeyList, type PasskeyRow } from '@/components/auth/PasskeyList';
import { SignOutEverywhere } from '@/components/site/SignOutEverywhere';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { SectionCard } from '@/components/ui/SectionCard';
import type { TeslaConnectionView } from '@/lib/accounts/tesla-connection-view';
import type { User } from '@/lib/db-types';
import { TeslaDisconnect } from './TeslaDisconnect';

interface AccountDetailsProps {
    user: Pick<User, 'id' | 'created_at' | 'email' | 'email_verified_at' | 'tesla_email'>;
    isAdmin: boolean;
    callback?: string;
}

export function AccountDetailsSection({ user, isAdmin, callback }: AccountDetailsProps) {
    const confirmedEmail = user.email_verified_at ? user.email : null;
    return (
        <SectionCard bodyClassName="space-y-4 text-sm">
            <div>
                <h2 className="font-medium">Sign-in email</h2>
                {confirmedEmail
                    ? <p className="break-all">{confirmedEmail}</p>
                    : <p className="italic">No confirmed email yet</p>}
            </div>
            <div className="space-y-2">
                <h2 className="font-medium">{confirmedEmail ? 'Change email' : 'Confirm your email'}</h2>
                <p className="text-muted-foreground">{confirmedEmail
                    ? 'We email a code to the new address. Your sign-in email changes once you enter it.'
                    : 'Confirm an email address so you can sign in with a code.'}</p>
                <EmailSignInForm purpose="email_change" callback={callback} prefillEmail={confirmedEmail ? '' : user.tesla_email ?? ''} />
            </div>
            <dl className="space-y-3 border-t border-border pt-4">
                <div>
                    <dt className="font-medium">Member since</dt>
                    <dd>{user.created_at ? new Date(Number(user.created_at)).toLocaleDateString(undefined, {
                        year: 'numeric', month: 'long', day: 'numeric',
                    }) : 'Unknown'}</dd>
                </div>
                <div>
                    <dt className="font-medium">User ID</dt>
                    <dd className="break-all font-mono select-all">{user.id}</dd>
                </div>
            </dl>
            {isAdmin && <Link tabIndex={0} className="inline-block underline" href="/admin">Admin dashboard</Link>}
        </SectionCard>
    );
}

export function SecuritySection({ passkeys }: { passkeys: PasskeyRow[] | null }) {
    return (
        <SectionCard className="mt-6" title="Security" bodyClassName="space-y-4">
            {passkeys && (
                <div className="space-y-2 border-b border-border pb-4">
                    <h4 className="font-medium">Passkeys</h4>
                    <p className="text-sm text-muted-foreground">
                        Sign in with Face ID, Touch ID or your device&apos;s screen lock instead of waiting for an email.
                    </p>
                    <PasskeyList initialPasskeys={passkeys} />
                </div>
            )}
            <form action="/logout" method="POST" className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-xs text-muted-foreground">Signs out this browser only.</p>
                <Button type="submit" variant="outline">Sign out</Button>
            </form>
            <SignOutEverywhere />
        </SectionCard>
    );
}

interface TeslaConnectionProps {
    connection: TeslaConnectionView;
    noticeMessage: string | null;
    revokeUrl: string | null;
}

export function TeslaConnectionSection({ connection, noticeMessage, revokeUrl }: TeslaConnectionProps) {
    const needsConnection = connection.state === 'not_connected';
    return (
        <SectionCard className="mt-6" title="Connections" bodyClassName="space-y-4">
            {noticeMessage && (
                <Alert variant="danger" role="alert">
                    <AlertTitle>Tesla account not connected</AlertTitle>
                    <AlertDescription>{noticeMessage}</AlertDescription>
                </Alert>
            )}
            <h4 className="font-medium">Tesla</h4>
            {connection.state === 'connected' && (
                <div className="flex items-center gap-3">
                    {connection.photoUrl ? (
                        <Image src={connection.photoUrl} alt="" width={48} height={48} className="rounded-full object-cover" />
                    ) : (
                        <span aria-hidden="true" className="grid size-12 shrink-0 place-items-center rounded-full bg-bg-muted dark:bg-slate-700 text-lg">
                            {connection.fullName?.[0] || connection.email?.[0] || 'T'}
                        </span>
                    )}
                    <div className="min-w-0 break-words text-sm">
                        <p className="font-medium">{connection.fullName}</p>
                        <p className="break-all">{connection.email}</p>
                    </div>
                </div>
            )}
            {connection.state === 'unreachable' && <p>We couldn&apos;t reach Tesla.</p>}
            <div className="flex flex-wrap items-center gap-3">
                <a tabIndex={0} href="/login?callback=%2Faccount">
                    <Button renderAs="span" variant={needsConnection ? 'primary' : 'outline'}>
                        {needsConnection ? 'Connect Tesla Powerwall' : 'Reconnect'}
                    </Button>
                </a>
                <TeslaDisconnect connected={connection.state === 'connected'} revokeUrl={revokeUrl} />
            </div>
        </SectionCard>
    );
}

export function DangerZoneSection() {
    return (
        <SectionCard className="mt-6" title="Danger zone">
            <Link tabIndex={0} href="/account-delete" prefetch={false}>
                <Button renderAs="span" variant="danger">Delete account…</Button>
            </Link>
        </SectionCard>
    );
}
