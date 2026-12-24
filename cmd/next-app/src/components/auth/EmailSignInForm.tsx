'use client';

import React, { useId, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { WebAuthnAbortService } from '@simplewebauthn/browser';
import { Button } from '@/components/ui/Button';
import { Input, Label } from '@/components/ui/Form';
import { CodeField, normalizeCodeInput } from './CodeField';
import { PasskeySignIn } from './PasskeySignIn';
import { UNAVAILABLE_MESSAGE, quotaMessage, safeNextPath, tooManyCodesMessage, verifyErrorMessage } from './copy';

interface EmailSignInFormProps {
    callback?: string;
    prefillEmail?: string;
    onUpdated?: () => void;
    /** `email_change` drives the signed-in account routes and lands back on /account. */
    purpose?: 'sign_in' | 'email_change';
    /** Decided on the server for this host. When false, nothing passkey-related renders. */
    passkeysAvailable?: boolean;
    autoPrompt?: boolean;
}

const ROUTES = {
    sign_in: { start: '/api/auth/email/start', verify: '/api/auth/email/verify' },
    email_change: { start: '/api/account/email', verify: '/api/account/email/verify' },
} as const;

interface ApiBody {
    error?: string;
    /** On `retry_later`: our own limiter (`rate_limited`) or the email provider's daily quota (`quota`). */
    reason?: string;
    retryAfter?: string;
    challengeId?: string;
    next?: string;
}

async function postJson(url: string, body: unknown): Promise<{ status: number; body: ApiBody }> {
    const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    const json = (await response.json().catch(() => ({}))) as ApiBody;
    return { status: response.status, body: json };
}

/** Email step, then the code step on the same page. Verifying a code sends the browser on to `next`. */
export function EmailSignInForm({ callback, onUpdated, prefillEmail = '', purpose = 'sign_in', passkeysAvailable = false, autoPrompt = false }: EmailSignInFormProps) {
    const router = useRouter();
    const routes = ROUTES[purpose];
    const changing = purpose === 'email_change';
    const withPasskeys = passkeysAvailable && !changing;
    const [passkeyBusy, setPasskeyBusy] = useState(false);
    const emailStarted = useRef(false);
    const emailId = useId();
    const [step, setStep] = useState<'email' | 'code' | 'updated'>('email');
    const [email, setEmail] = useState(prefillEmail);
    const [challengeId, setChallengeId] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [codeAttempt, setCodeAttempt] = useState(0);
    // A ref, not state: a second completed code in the same tick must not start a second verify.
    const verifying = useRef(false);

    const send = async () => {
        if (passkeyBusy) return;
        emailStarted.current = true;
        // A waiting passkey autofill ceremony must not collide with the email being sent.
        if (withPasskeys) WebAuthnAbortService.cancelCeremony();
        setBusy(true);
        setError(null);
        try {
            const { status, body } = await postJson(routes.start, { email, callback });
            if (status === 200 && body.challengeId) {
                setChallengeId(body.challengeId);
                setStep('code');
                setCodeAttempt(attempt => attempt + 1);
            } else if (status === 429 && body.retryAfter) {
                setError(body.reason === 'quota' ? quotaMessage(body.retryAfter) : tooManyCodesMessage(body.retryAfter));
            } else if (status === 400) {
                setError('Enter a valid email address.');
            } else {
                setError(UNAVAILABLE_MESSAGE);
            }
        } catch {
            setError(UNAVAILABLE_MESSAGE);
        } finally {
            setBusy(false);
        }
    };

    const verify = async (code: string) => {
        if (!challengeId || verifying.current) return;
        verifying.current = true;
        setBusy(true);
        setError(null);
        let navigating = false;
        try {
            const { status, body } = await postJson(routes.verify, changing && callback ? { challengeId, code, callback } : { challengeId, code });
            // With a callback the change is a gate step, so carry on to where the person was headed.
            if (status === 200 && changing && !callback) {
                onUpdated?.();
                setStep('updated');
                setEmail('');
                setChallengeId(null);
                router.refresh();
            } else if (status === 200) {
                router.push(safeNextPath(body.next));
                navigating = true;
            } else {
                setError(verifyErrorMessage(body.error, body.retryAfter));
                setCodeAttempt(attempt => attempt + 1);
            }
        } catch {
            setError(UNAVAILABLE_MESSAGE);
            setCodeAttempt(attempt => attempt + 1);
        } finally {
            verifying.current = false;
            // On success the buttons stay disabled while the page changes.
            if (!navigating) setBusy(false);
        }
    };

    // A real form around the code field lets iOS Safari offer the emailed code.
    const form = step === 'code' ? (
        <form
            className="space-y-6"
            onSubmit={(event) => {
                event.preventDefault();
                const code = normalizeCodeInput(String(new FormData(event.currentTarget).get('code') ?? ''));
                if (code.length === 6) void verify(code);
            }}
        >
            <div className="space-y-2">
                <h2 className="text-lg font-semibold text-foreground">Check your inbox</h2>
                <p className="text-sm text-foreground">
                    We sent a {changing ? 'confirmation' : 'sign-in'} code to {email}. It expires in 15 minutes.
                </p>
            </div>
            {error ? <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p> : null}
            <CodeField key={codeAttempt} label={changing ? 'Confirmation code' : 'Sign-in code'} autoFocus onComplete={(code) => { void verify(code); }} />
            <Button type="submit" disabled={busy} className="w-full">{changing ? 'Confirm' : 'Sign in'}</Button>
            <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" disabled={busy} onClick={() => { void send(); }}>
                    Resend code
                </Button>
                <Button type="button" variant="outline" disabled={busy} onClick={() => { emailStarted.current = false; setStep('email'); setError(null); }}>
                    Use a different email
                </Button>
            </div>
        </form>
    ) : (
        <form
            className="space-y-4"
            onSubmit={(event) => {
                event.preventDefault();
                void send();
            }}
        >
            <div className="space-y-2">
                <Label htmlFor={emailId}>Email</Label>
                <Input
                    id={emailId}
                    readOnly={passkeyBusy}
                    name="email"
                    type="email"
                    autoComplete={withPasskeys ? 'username webauthn' : 'email'}
                    inputMode="email"
                    required
                    value={email}
                    onChange={(event) => {
                        if (step === 'updated') setStep('email');
                        setEmail(event.target.value);
                    }}
                />
            </div>
            {error ? <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p> : null}
            <Button type="submit" disabled={busy || passkeyBusy} className="w-full">{changing ? 'Email me a confirmation code' : 'Email me a sign-in code'}</Button>
        </form>
    );

    if (changing) {
        return (
            <>
                <p role="status" className="text-sm text-foreground empty:sr-only">
                    {step === 'updated' ? 'Sign-in email updated.' : ''}
                </p>
                {form}
            </>
        );
    }
    if (!withPasskeys || step === 'code') return form;
    return (
        <div className="space-y-4">
            {form}
            <PasskeySignIn
                callback={callback}
                autoPrompt={autoPrompt}
                emailStarted={emailStarted}
                busy={busy || passkeyBusy}
                setBusy={setPasskeyBusy}
            />
        </div>
    );
}
