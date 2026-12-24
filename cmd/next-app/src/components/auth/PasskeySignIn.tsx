'use client';

import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useRouter } from 'next/navigation';
import { WebAuthnAbortService, browserSupportsWebAuthn, browserSupportsWebAuthnAutofill } from '@simplewebauthn/browser';
import { consumePasskeyPreference } from '@/lib/accounts/passkey-preference';
import { Button } from '@/components/ui/Button';
import { safeNextPath } from './copy';
import { requestSignInOptions, signInWithPasskey } from './passkey-client';

interface PasskeySignInProps {
    /** The page the person was heading to; passkey sign-in lands there instead of /account. */
    callback?: string;
    autoPrompt: boolean;
    emailStarted: React.RefObject<boolean>;
    busy: boolean;
    setBusy: (busy: boolean) => void;
}

/**
 * The "Sign in with a passkey" button, plus conditional UI: once mounted, the browser can offer a
 * passkey from the email field's autofill. Pressing the button ends that waiting ceremony first.
 * The parent renders it only when the server says passkeys are available for this host.
 */
export function PasskeySignIn({ callback, autoPrompt, emailStarted, busy, setBusy }: PasskeySignInProps) {
    const router = useRouter();
    // False on the server and during hydration, then the browser's answer (it never changes).
    const supported = useSyncExternalStore(() => () => undefined, browserSupportsWebAuthn, () => false);
    const [error, setError] = useState<string | null>(null);
    const finishing = useRef(false);
    const manualStarted = useRef(false);
    const pendingOptions = useRef<ReturnType<typeof requestSignInOptions> | null>(null);

    const handle = (result: Awaited<ReturnType<typeof signInWithPasskey>>): void => {
        if (result.ok) {
            finishing.current = true;
            router.push(safeNextPath(callback ?? result.next));
        } else {
            finishing.current = false;
            setBusy(false);
            setError(result.message);
        }
    };

    useEffect(() => {
        if (!supported) return;
        let mounted = true;
        const start = async (exclusive: boolean) => {
            const canAutofill = () => mounted && !manualStarted.current && !emailStarted.current;
            // Defer consumption until after the development Strict Mode setup/cleanup cycle.
            await Promise.resolve();
            if (!canAutofill() || document.visibilityState === 'hidden') return;
            if (exclusive && autoPrompt && consumePasskeyPreference()) {
                setBusy(true);
                const result = await signInWithPasskey(false, requestSignInOptions(AbortSignal.timeout?.(15000)), canAutofill);
                if (mounted && result.ok) router.replace(safeNextPath(callback ?? '/'));
                else if (mounted) handle(result);
                return;
            }
            if (!(await browserSupportsWebAuthnAutofill()) || !canAutofill()) return;
            // Each response sets the same challenge cookie. Hand the button this request
            // while it is in flight so a late response cannot overwrite its challenge.
            const options = requestSignInOptions().finally(() => { pendingOptions.current = null; });
            pendingOptions.current = options;
            const result = await signInWithPasskey(true, options, canAutofill, () => {
                // Once verification starts it can set the session cookie. Let that sign-in finish.
                finishing.current = true;
                setBusy(true);
            });
            // A cancelled or ended autofill says nothing and must not wipe an error the button showed.
            if (mounted && (result.ok || (!manualStarted.current && result.message))) handle(result);
        };
        // All tabs share the challenge cookie. A second mount must neither prompt nor
        // replace another tab's challenge with one for conditional autofill.
        const whenVisible = () => {
            if (document.visibilityState === 'hidden') return;
            document.removeEventListener('visibilitychange', whenVisible);
            if (!navigator.locks) {
                void start(false);
                return;
            }
            void navigator.locks.request('passkey-sign-in', { ifAvailable: true }, async lock => {
                if (lock) await start(true);
            }).catch(() => { /* Storage access denied. Manual sign-in stays available. */ });
        };
        document.addEventListener('visibilitychange', whenVisible);
        whenVisible();
        return () => {
            mounted = false;
            document.removeEventListener('visibilitychange', whenVisible);
            WebAuthnAbortService.cancelCeremony();
        };
        // Start once for this sign-in screen, when browser support is known.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [supported]);

    if (!supported) return null;

    const press = async () => {
        if (finishing.current || busy) return;
        manualStarted.current = true;
        // The waiting autofill ceremony must not collide with this one.
        WebAuthnAbortService.cancelCeremony();
        setBusy(true);
        setError(null);
        const result = await signInWithPasskey(false, pendingOptions.current ?? requestSignInOptions());
        handle(result);
    };

    return (
        <div className="space-y-3">
            {error ? <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p> : null}
            <Button type="button" variant="outline" disabled={busy} className="w-full" onClick={() => { void press(); }}>
                Sign in with a passkey
            </Button>
        </div>
    );
}
