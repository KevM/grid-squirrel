'use client';

import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useRouter } from 'next/navigation';
import { WebAuthnAbortService, browserSupportsWebAuthn, browserSupportsWebAuthnAutofill } from '@simplewebauthn/browser';
import { AUTOFILL_SLOTS, type SignInMode, consumePasskeyPreference, hasPasskeyPreference } from '@/lib/accounts/passkey-preference';
import { Button } from '@/components/ui/Button';
import { safeNextPath } from './copy';
import { requestSignInOptions, signInWithPasskey } from './passkey-client';

interface PasskeySignInProps {
    /** The page the person was heading to; passkey sign-in lands there instead of /account. */
    callback?: string;
    autoPrompt: boolean;
    primary?: boolean;
    /** Only the email form can host a conditional WebAuthn request. */
    emailStarted?: React.RefObject<boolean>;
    busy: boolean;
    setBusy: (busy: boolean) => void;
}

/**
 * The "Sign in with a passkey" button, plus conditional UI: once mounted, the browser can offer a
 * passkey from the email field's autofill. Pressing the button ends that waiting ceremony first.
 * The parent renders it only when the server says passkeys are available for this host.
 */
export function PasskeySignIn({ callback, autoPrompt, primary, emailStarted, busy, setBusy }: PasskeySignInProps) {
    const router = useRouter();
    const welcome = !emailStarted;
    // False on the server and during hydration, then the browser's answer (it never changes).
    const supported = useSyncExternalStore(() => () => undefined, browserSupportsWebAuthn, () => false);
    const [error, setError] = useState<string | null>(null);
    const finishing = useRef(false);
    const manualStarted = useRef(false);
    const handoff = useRef<ReturnType<typeof signInWithPasskey> | null>(null);
    const pendingOptions = useRef<ReturnType<typeof requestSignInOptions> | null>(null);

    const handle = (result: Awaited<ReturnType<typeof signInWithPasskey>>): void => {
        if (result.ok) {
            finishing.current = true;
            if (welcome) router.refresh();
            else router.push(safeNextPath(callback ?? result.next));
        } else {
            finishing.current = false;
            setBusy(false);
            setError(result.message);
        }
    };

    useEffect(() => {
        if (!supported || !emailStarted) return;
        let mounted = true;
        const start = async (mode: SignInMode) => {
            const canAutofill = () => mounted && !manualStarted.current && !emailStarted.current;
            if (!canAutofill() || document.visibilityState === 'hidden') return;
            if (mode === 'automatic') {
                if (!hasPasskeyPreference()) return;
                setBusy(true);
                const options = await requestSignInOptions(mode);
                if (!canAutofill()) return;
                // A 204 means the page is stale. Leave any newly armed preference intact.
                if ((!options.ok && !options.message) || document.hidden || !consumePasskeyPreference()) {
                    setBusy(false);
                    return;
                }
                const result = await signInWithPasskey(false, Promise.resolve(options), canAutofill);
                if (mounted && result.ok) router.replace(safeNextPath(callback ?? '/'));
                else if (mounted) handle(result);
                return;
            }
            if (!(await browserSupportsWebAuthnAutofill()) || !canAutofill()) return;
            // Hand the button this request
            // while it is in flight so a late response cannot overwrite its challenge.
            const options = requestSignInOptions(mode).finally(() => { pendingOptions.current = null; });
            pendingOptions.current = options;
            const result = await signInWithPasskey(true, options, canAutofill, () => {
                // Once verification starts it can set the session cookie. Let that sign-in finish.
                finishing.current = true;
                setBusy(true);
            });
            // Keep this tab's slot reserved until the button finishes using its challenge.
            if (handoff.current) await handoff.current;
            // A cancelled or ended autofill says nothing and must not wipe an error the button showed.
            if (mounted && (result.ok || (!manualStarted.current && result.message))) handle(result);
        };
        // One lock per challenge cookie. Pick the mode before taking its lock:
        // a stale page must never wait for autofill under the automatic lock.
        const whenVisible = () => {
            if (!mounted || document.visibilityState === 'hidden') return;
            document.removeEventListener('visibilitychange', whenVisible);
            if (!navigator.locks) {
                void start('manual');
                return;
            }
            const automatic = autoPrompt && hasPasskeyPreference();
            const reserve = async () => {
                const modes: readonly SignInMode[] = automatic ? ['automatic'] : AUTOFILL_SLOTS;
                for (const mode of modes) {
                    const name = automatic ? 'passkey-sign-in' : `passkey-autofill-${mode}`;
                    const acquired = await navigator.locks.request(name, { ifAvailable: true }, async lock => {
                        if (!lock) return false;
                        await start(mode);
                        return true;
                    });
                    if (acquired || !mounted) return;
                }
            };
            void reserve().catch(() => { /* Storage access denied. Manual sign-in stays available. */ });
        };
        document.addEventListener('visibilitychange', whenVisible);
        // Avoid competing with the discarded Strict Mode mount for the same lock.
        queueMicrotask(whenVisible);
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
        consumePasskeyPreference();
        // The waiting autofill ceremony must not collide with this one.
        WebAuthnAbortService.cancelCeremony();
        setBusy(true);
        setError(null);
        const pending = pendingOptions.current;
        const attempt = signInWithPasskey(false, pending ?? requestSignInOptions());
        if (pending) handoff.current = attempt;
        handle(await attempt);
    };

    return (
        <div className="space-y-3">
            {error ? <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p> : null}
            <Button
                type="button"
                variant={primary ? 'primary' : 'outline'}
                size={welcome ? 'lg' : 'md'}
                disabled={busy}
                className={primary ? 'w-full dark:bg-cyan-200 dark:text-slate-950' : 'w-full'}
                onClick={() => { void press(); }}
            >
                Sign in with a passkey
            </Button>
        </div>
    );
}

/** Explicit choices on the signed-out home card. No challenge until the person asks. */
export function WelcomeSignIn({ preferred }: { preferred: boolean }) {
    const [busy, setBusy] = useState(false);
    const supported = useSyncExternalStore(() => () => undefined, browserSupportsWebAuthn, () => false);
    const passkeyFirst = supported && preferred;
    const passkey = supported && (
        <PasskeySignIn autoPrompt={false} primary={passkeyFirst} busy={busy} setBusy={setBusy} />
    );
    return (
        <div className="mt-6 space-y-3">
            {passkeyFirst && passkey}
            <a
                tabIndex={0}
                href="/sign-in?method=email&callback=%2F"
                aria-disabled={busy}
                onClick={event => { if (busy) event.preventDefault(); }}
                className="block rounded-md"
            >
                <Button
                    renderAs="span"
                    variant={passkeyFirst ? 'outline' : 'primary'}
                    size="lg"
                    className={passkeyFirst ? 'w-full' : 'w-full dark:bg-cyan-200 dark:text-slate-950'}
                    disabled={busy}
                >
                    Sign in with email
                </Button>
            </a>
            {!passkeyFirst && passkey}
        </div>
    );
}
