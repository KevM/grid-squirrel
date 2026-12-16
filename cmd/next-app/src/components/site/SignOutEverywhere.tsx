'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Button } from '@/components/ui/Button';

type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

/** Ends every session, disconnects every connected app and revokes every integration token. True when the server confirmed it. */
export async function requestSignOutEverywhere(fetchFn: FetchFn = fetch): Promise<boolean> {
    try {
        const res = await fetchFn('/api/auth/sign-out-everywhere', { method: 'POST' });
        return res.ok;
    } catch {
        return false;
    }
}

interface PanelProps {
    confirming: boolean;
    busy: boolean;
    error: string;
    onStart: () => void;
    onCancel: () => void;
    onConfirm: () => void;
}

/** Two steps: the first click only asks; the second, on the danger button, signs out. */
export function SignOutEverywherePanel({ confirming, busy, error, onStart, onCancel, onConfirm }: PanelProps) {
    return (
        <div className="space-y-3 border-t border-gray-200 pt-4 dark:border-slate-700">
            {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
            {confirming ? (
                <>
                    <p className="text-sm">
                        Sign out on all devices, including this one? You’ll need to reconnect your apps
                        and create new integration tokens for your scripts.
                    </p>
                    <div className="flex flex-wrap justify-end gap-2">
                        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onCancel}>
                            Cancel
                        </Button>
                        <Button type="button" variant="danger" size="sm" disabled={busy} onClick={onConfirm}>
                            Sign out everywhere
                        </Button>
                    </div>
                </>
            ) : (
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0 flex-1 basis-40">
                        <h4 className="text-sm font-medium">All devices</h4>
                        <p className="mt-1 text-sm text-gray-600 dark:text-gray-300">Disconnects apps and revokes integration tokens.</p>
                    </div>
                    <Button className="ml-auto" type="button" variant="danger-outline" size="sm" onClick={onStart}>
                        Sign out everywhere
                    </Button>
                </div>
            )}
        </div>
    );
}

/** Sign out everywhere, behind a confirmation. On success the session is gone, so leave for the signed-out home page. */
export function SignOutEverywhere() {
    const router = useRouter();
    const [confirming, setConfirming] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    async function confirm() {
        setBusy(true);
        setError('');
        if (await requestSignOutEverywhere()) {
            // The cookie is cleared; refresh so no signed-in server data stays rendered.
            router.replace('/');
            router.refresh();
            return;
        }
        setError('Couldn’t sign out everywhere. Try again.');
        setBusy(false);
    }

    return (
        <SignOutEverywherePanel
            confirming={confirming}
            busy={busy}
            error={error}
            onStart={() => { setError(''); setConfirming(true); }}
            onCancel={() => setConfirming(false)}
            onConfirm={() => void confirm()}
        />
    );
}
