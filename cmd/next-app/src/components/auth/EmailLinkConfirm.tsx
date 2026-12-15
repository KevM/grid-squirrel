'use client';

import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/Button';
import { UNAVAILABLE_MESSAGE, safeNextPath, verifyErrorMessage } from './copy';

interface EmailLinkConfirmProps {
    challengeId: string;
    token: string;
    /** `change` finishes an email change for a signed-in owner; anything else signs in. */
    purpose?: string;
}

/**
 * The link page's only request. Opening the link does nothing: the email scanner that
 * prefetches links must not consume a sign-in, so the owner presses the button.
 */
export function EmailLinkConfirm({ challengeId, token, purpose }: EmailLinkConfirmProps) {
    const router = useRouter();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const confirm = async () => {
        setBusy(true);
        setError(null);
        let navigating = false;
        try {
            const url = purpose === 'change' ? '/api/account/email/verify' : '/api/auth/email/verify';
            const response = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ challengeId, token }),
            });
            const body = (await response.json().catch(() => ({}))) as { error?: string; retryAfter?: string; next?: string };
            if (response.ok) {
                navigating = true;
                router.push(safeNextPath(body.next));
            } else {
                setError(verifyErrorMessage(body.error, body.retryAfter));
            }
        } catch {
            setError(UNAVAILABLE_MESSAGE);
        } finally {
            if (!navigating) setBusy(false);
        }
    };

    return (
        <div className="space-y-4">
            {error ? <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p> : null}
            <Button type="button" disabled={busy} className="w-full" onClick={() => { void confirm(); }}>
                {purpose === 'change' ? 'Confirm email' : 'Sign in'}
            </Button>
        </div>
    );
}
