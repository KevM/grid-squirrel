import Image from 'next/image';
import Link from 'next/link';
import { SignInEmail } from './SignInEmail';
import { PasskeyList, type PasskeyRow } from '@/components/auth/PasskeyList';
import { SignOutEverywhere } from '@/components/site/SignOutEverywhere';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { SectionCard } from '@/components/ui/SectionCard';
import type { TeslaConnectionView } from '@/lib/accounts/tesla-connection-view';
import type { SiteSummary } from '@/lib/site-repo';
import type { User } from '@/lib/db-types';
import { TeslaDisconnect } from './TeslaDisconnect';

interface AccountDetailsProps {
    user: Pick<User, 'id' | 'created_at' | 'email' | 'email_verified_at' | 'tesla_email'>;
    callback?: string;
}

export function AccountDetailsSection({ user, callback }: AccountDetailsProps) {
    const confirmedEmail = user.email_verified_at ? user.email ?? null : null;
    return (
        <SectionCard className="mt-6" bodyClassName="space-y-4 text-sm">
            <SignInEmail confirmedEmail={confirmedEmail} suggestedEmail={confirmedEmail ? null : user.tesla_email} callback={callback} />
            {user.created_at && (
                <p className="border-t border-gray-200 pt-4 text-gray-600 dark:border-slate-700 dark:text-gray-300">
                    <span>Member since</span>{' '}
                    {new Date(Number(user.created_at)).toLocaleDateString(undefined, {
                        year: 'numeric', month: 'long', day: 'numeric',
                    })}
                </p>
            )}
            <details className="text-gray-600 dark:text-gray-300">
                <summary tabIndex={0} className="cursor-pointer">User ID</summary>
                <p className="mt-1 break-all font-mono select-all">{user.id}</p>
            </details>
        </SectionCard>
    );
}

export function SecuritySection({ passkeys }: { passkeys: PasskeyRow[] | null }) {
    return (
        <SectionCard className="mt-6" title="Security" bodyClassName="space-y-4">
            {passkeys && <PasskeyList initialPasskeys={passkeys} />}
            <form action="/logout" method="POST" className="flex items-center justify-between gap-3">
                <h4 className="text-sm font-medium">This browser</h4>
                <Button type="submit" variant="outline" size="sm">Sign out</Button>
            </form>
            <SignOutEverywhere />
        </SectionCard>
    );
}

interface TeslaConnectionProps {
    connection: TeslaConnectionView;
    updated: boolean;
    sites: SiteSummary[];
    disconnected: boolean;
    noticeMessage: string | null;
    revokeUrl: string | null;
}

export function TeslaConnectionSection({ connection, updated, sites, disconnected, noticeMessage, revokeUrl }: TeslaConnectionProps) {
    return (
        <SectionCard title="Connections" bodyClassName="space-y-4">
            {noticeMessage && (
                <Alert variant="danger" role="alert">
                    <AlertTitle>Tesla account not connected</AlertTitle>
                    <AlertDescription>{noticeMessage}</AlertDescription>
                </Alert>
            )}
            <TeslaDisconnect
                status={disconnected ? 'disconnected' : connection.state}
                revokeUrl={revokeUrl}
            >
                {connection.state === 'connected' && (updated || !sites.length) && (
                    <Alert variant={sites.length ? 'success' : 'warning'} className="w-full">
                        <AlertTitle>{sites.length ? 'Tesla connection updated'
                            : updated ? 'Tesla connected, but no homes are available' : 'No homes available'}</AlertTitle>
                        {!sites.length && (
                            <AlertDescription>
                                Check that your home appears in the Tesla app. If someone else owns it, ask the owner to invite you. Then reconnect Tesla.
                            </AlertDescription>
                        )}
                    </Alert>
                )}
                {connection.state === 'connected' && (
                    <div className="flex min-w-0 items-center gap-3">
                        {connection.photoUrl ? (
                            <Image src={connection.photoUrl} alt="" width={40} height={40} className="rounded-full object-cover" />
                        ) : (
                            <span aria-hidden="true" className="grid size-10 shrink-0 place-items-center rounded-full bg-bg-muted dark:bg-slate-700">
                                {connection.fullName?.[0] || connection.email?.[0] || 'T'}
                            </span>
                        )}
                        <div className="min-w-0 text-sm">
                            <h4 className="font-medium">Tesla Powerwall · Connected</h4>
                            {sites.length > 0 && (
                                <p className="break-words">
                                    {sites.length === 1 ? (sites[0].name ? `1 home · ${sites[0].name}` : '1 home') : `${sites.length} homes`}
                                </p>
                            )}
                            <div className="break-words text-gray-600 dark:text-gray-300">
                                {connection.fullName && <p>{connection.fullName}</p>}
                                {connection.email && <p className="break-all">{connection.email}</p>}
                            </div>
                        </div>
                    </div>
                )}
            </TeslaDisconnect>
        </SectionCard>
    );
}

export function DangerZoneSection() {
    return (
        <SectionCard className="mt-6" title="Danger zone">
            <Link tabIndex={0} href="/account-delete" prefetch={false}>
                <Button renderAs="span" variant="danger-outline">Delete account…</Button>
            </Link>
        </SectionCard>
    );
}
