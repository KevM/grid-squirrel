'use client';

import { useRouter } from 'next/navigation';
import { type ReactNode, useId, useState } from 'react';
import { Dialog } from '@/components/ui/Dialog';
import type { TeslaConnectionView } from '@/lib/accounts/tesla-connection-view';
import { Button } from '@/components/ui/Button';

type State = 'idle' | 'confirming' | 'busy' | 'blocked' | 'failed' | { disconnected: true; revokeUrl: string | null };

interface TeslaDisconnectProps {
    revokeUrl: string | null;
    status?: TeslaConnectionView['state'] | 'disconnected';
    children?: ReactNode;
}

const loginUrl = '/login?callback=%2Faccount';

export function TeslaDisconnect({ revokeUrl, status = 'connected', children }: TeslaDisconnectProps) {
    const titleId = useId();
    const router = useRouter();
    const [state, setState] = useState<State>('idle');

    async function confirm() {
        setState('busy');
        const response = await fetch('/api/account/tesla/disconnect', { method: 'POST' }).catch(() => null);
        if (response?.status === 204 || response?.status === 409) {
            // Show the result immediately while the server refreshes the account.
            setState({ disconnected: true, revokeUrl });
            router.refresh();
        } else {
            setState(response?.status === 423 ? 'blocked' : 'failed');
        }
    }

    if (typeof state === 'object' || status === 'disconnected') {
        const consentUrl = typeof state === 'object' ? state.revokeUrl : revokeUrl;
        return (
            <div className="space-y-4 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <div role="status" className="flex-1 basis-56">
                        <h4 className="font-medium">Tesla disconnected</h4>
                        <p className="mt-1 text-gray-600 dark:text-gray-300">Your history and settings are saved. Updates will resume when you reconnect.</p>
                    </div>
                    <a tabIndex={0} href={loginUrl}>
                        <Button renderAs="span" size="sm">Reconnect Tesla</Button>
                    </a>
                </div>
                {consentUrl && (
                    <p className="border-t border-gray-200 pt-3 text-gray-600 dark:text-gray-300 dark:border-slate-700">
                        <a tabIndex={0} href={consentUrl} className="underline underline-offset-2">Remove Grid Squirrel from Tesla’s approved apps</a> (optional)
                    </p>
                )}
            </div>
        );
    }

    const connected = status === 'connected';
    const busy = state === 'busy';
    const cancel = () => setState('idle');
    return (
        <div className="flex flex-wrap items-center justify-between gap-4">
            {connected ? children : (
                <div className="text-sm">
                    <h4 className="font-medium">Tesla Powerwall</h4>
                    {status === 'unreachable' && <p className="mt-1 text-gray-600 dark:text-gray-300">We couldn&apos;t reach Tesla.</p>}
                </div>
            )}
            <div className="flex flex-wrap gap-2">
                <a tabIndex={0} href={loginUrl}>
                    <Button renderAs="span" size="sm" variant={connected ? 'outline' : 'primary'}>
                        {status === 'not_connected' ? 'Connect Tesla Powerwall' : 'Reconnect'}
                    </Button>
                </a>
                {connected && (
                    <Button type="button" size="sm" variant="danger-outline" onClick={() => setState('confirming')}>Disconnect</Button>
                )}
            </div>
            {connected && state !== 'idle' && (
                <Dialog labelledBy={titleId} dismissible={!busy} onClose={cancel}>
                    <div className="space-y-4">
                        <h2 id={titleId} className="text-lg font-semibold">Disconnect Tesla?</h2>
                        <p className="text-sm">Updates from this Tesla account will stop. We’ll keep your history and settings. You can reconnect anytime.</p>
                        {state === 'blocked' && (
                            <p role="alert" className="text-sm text-red-700 dark:text-red-300">
                                Battery Saver needs this connection to restore your backup reserve. Turn off Battery Saver or wait for it to finish, then try again.
                            </p>
                        )}
                        {state === 'failed' && <p role="alert" className="text-sm text-red-700 dark:text-red-300">We couldn&apos;t disconnect Tesla. Try again.</p>}
                        <div className="flex flex-wrap justify-end gap-2">
                            <Button type="button" variant="outline" disabled={busy} onClick={cancel}>Cancel</Button>
                            <Button type="button" variant="danger" disabled={busy} onClick={confirm}>Disconnect Tesla</Button>
                        </div>
                    </div>
                </Dialog>
            )}
        </div>
    );
}
