'use client';

import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/Button';
import { markPasskeyOfferSeen, registerPasskey } from './passkey-client';

interface PasskeyOfferProps {
    /** Where to go afterwards. Already checked by the page. */
    next: string;
}

/** The one-time "add a passkey?" step after an emailed sign-in. Either answer is remembered on this device. */
export function PasskeyOffer({ next }: PasskeyOfferProps) {
    const router = useRouter();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const add = async () => {
        setBusy(true);
        setError(null);
        const result = await registerPasskey();
        if (result.ok) {
            await markPasskeyOfferSeen();
            router.push(next);
            return;
        }
        setError(result.message);
        setBusy(false);
    };

    const notNow = async () => {
        setBusy(true);
        await markPasskeyOfferSeen();
        router.push(next);
    };

    return (
        <div className="space-y-4">
            {error ? <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p> : null}
            <div className="flex flex-wrap gap-2">
                <Button type="button" disabled={busy} onClick={() => { void add(); }}>Add a passkey</Button>
                <Button type="button" variant="outline" disabled={busy} onClick={() => { void notNow(); }}>Not now</Button>
            </div>
        </div>
    );
}
