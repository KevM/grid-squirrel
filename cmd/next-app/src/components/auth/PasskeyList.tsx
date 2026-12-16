'use client';

import React, { useId, useState, useSyncExternalStore } from 'react';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { UNAVAILABLE_MESSAGE } from './copy';
import { registerPasskey } from './passkey-client';

export interface PasskeyRow {
    id: string;
    createdAt: string;
    lastUsedAt: string | null;
}

interface PasskeyListProps {
    initialPasskeys: PasskeyRow[];
}

/** The viewer's locale and zone exist only in the browser; the server prints the UTC date until then. */
function formatDate(iso: string, inBrowser: boolean): string {
    return inBrowser ? new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' }) : iso.slice(0, 10);
}

async function fetchPasskeys(): Promise<PasskeyRow[] | null> {
    try {
        const response = await fetch('/api/account/passkeys', { cache: 'no-store' });
        if (!response.ok) return null;
        const body = (await response.json()) as { passkeys?: PasskeyRow[] };
        return body.passkeys ?? null;
    } catch {
        return null;
    }
}

/** The account's passkeys with a confirmed remove and an add button. The server decides whether this renders at all. */
export function PasskeyList({ initialPasskeys }: PasskeyListProps) {
    const [passkeys, setPasskeys] = useState(initialPasskeys);
    const [removing, setRemoving] = useState<PasskeyRow | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const titleId = useId();
    // False on the server and during hydration, so the first paint matches; true afterwards.
    const inBrowser = useSyncExternalStore(() => () => undefined, () => true, () => false);

    const refresh = async () => {
        const next = await fetchPasskeys();
        if (next) setPasskeys(next);
    };

    const add = async () => {
        setBusy(true);
        setError(null);
        const result = await registerPasskey();
        if (result.ok) await refresh();
        else setError(result.message);
        setBusy(false);
    };

    const confirmRemove = async () => {
        if (!removing) return;
        setBusy(true);
        setError(null);
        try {
            const response = await fetch(`/api/account/passkeys/${encodeURIComponent(removing.id)}`, { method: 'DELETE' });
            // 404 means it is already gone; either way the list should show what is left.
            if (response.ok || response.status === 404) {
                setRemoving(null);
                await refresh();
            } else {
                setError(UNAVAILABLE_MESSAGE);
                setRemoving(null);
            }
        } catch {
            setError(UNAVAILABLE_MESSAGE);
            setRemoving(null);
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className="space-y-3 border-b border-gray-200 pb-4 dark:border-slate-700">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0 flex-1 basis-40">
                    <h4 className="text-sm font-medium">Passkeys</h4>
                    {passkeys.length === 0 && (
                        <p className="mt-1 text-sm text-gray-600 dark:text-gray-300">Sign in with Face ID, Touch ID or your screen lock.</p>
                    )}
                </div>
                <Button className="ml-auto" type="button" size="sm" variant="outline" disabled={busy} onClick={() => { void add(); }}>
                    Add a passkey
                </Button>
            </div>
            {error ? <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p> : null}
            {passkeys.length > 0 && (
                <ul className="divide-y divide-gray-200 dark:divide-gray-700">
                    {passkeys.map((passkey, index) => (
                        <li key={passkey.id} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
                            <div className="text-sm text-foreground">
                                <p>Added <time dateTime={passkey.createdAt}>{formatDate(passkey.createdAt, inBrowser)}</time></p>
                                <p>
                                    {passkey.lastUsedAt
                                        ? <>Last used <time dateTime={passkey.lastUsedAt}>{formatDate(passkey.lastUsedAt, inBrowser)}</time></>
                                        : 'Never used'}
                                </p>
                            </div>
                            <Button
                                type="button"
                                variant="danger-outline"
                                size="sm"
                                disabled={busy}
                                aria-label={`Remove passkey ${index + 1}`}
                                onClick={() => { setError(null); setRemoving(passkey); }}
                            >
                                Remove
                            </Button>
                        </li>
                    ))}
                </ul>
            )}
            {removing ? (
                <Dialog labelledBy={titleId} dismissible={!busy} onClose={() => setRemoving(null)}>
                    <div className="space-y-4">
                        <h2 id={titleId} className="text-lg font-semibold text-foreground">Remove this passkey?</h2>
                        <p className="text-sm text-foreground">
                            {passkeys.length === 1
                                ? "It's your only passkey. After you remove it, you'll sign in with an emailed code."
                                : "You won't be able to sign in with it anymore."}
                        </p>
                        <div className="flex flex-wrap justify-end gap-2">
                            <Button type="button" variant="outline" disabled={busy} onClick={() => setRemoving(null)}>Cancel</Button>
                            <Button type="button" variant="danger" disabled={busy} onClick={() => { void confirmRemove(); }}>Remove passkey</Button>
                        </div>
                    </div>
                </Dialog>
            ) : null}
        </div>
    );
}
