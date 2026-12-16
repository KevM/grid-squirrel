'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Button } from '@/components/ui/Button';

type State = 'idle' | 'confirming' | 'busy' | 'failed' | { disconnected: true; revokeUrl: string | null };

export function TeslaDisconnect({ revokeUrl, connected = true }: { revokeUrl: string | null; connected?: boolean }) {
    const router = useRouter();
    const [state, setState] = useState<State>('idle');

    async function confirm() {
        setState('busy');
        const response = await fetch('/api/account/tesla/disconnect', { method: 'POST' }).catch(() => null);
        if (response?.status === 204 || response?.status === 409) {
            // The refreshed page no longer has the connection's app or its revoke URL.
            setState({ disconnected: true, revokeUrl });
            router.refresh();
        } else {
            setState('failed');
        }
    }

    if (typeof state === 'object') {
        return (
            <div role="status" className="space-y-2 text-sm">
                <p>Tesla disconnected.</p>
                {state.revokeUrl && (
                    <a tabIndex={0} href={state.revokeUrl} className="underline">
                        Also remove Grid Squirrel&apos;s access in your Tesla account
                    </a>
                )}
            </div>
        );
    }
    if (!connected) return null;
    if (state === 'idle') {
        return <Button type="button" variant="outline" onClick={() => setState('confirming')}>Disconnect</Button>;
    }

    return (
        <div className="space-y-2 text-sm">
            <p>Disconnect Tesla? Grid Squirrel stops updating your homes. Your history and settings stay, and reconnecting picks up where you left off.</p>
            {state === 'failed' && <p role="alert">We couldn&apos;t disconnect Tesla. Try again.</p>}
            <div className="flex flex-wrap gap-2">
                <Button type="button" variant="secondary" disabled={state === 'busy'} onClick={() => setState('idle')}>
                    Cancel
                </Button>
                <Button type="button" variant="danger" disabled={state === 'busy'} onClick={confirm}>
                    Disconnect Tesla
                </Button>
            </div>
        </div>
    );
}
