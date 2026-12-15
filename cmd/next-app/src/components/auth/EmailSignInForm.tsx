'use client';

import React, { useId, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/Button';
import { Input, Label } from '@/components/ui/Form';
import { CodeField } from './CodeField';
import { quotaMessage, tooManyCodesMessage, verifyErrorMessage } from './copy';

interface EmailSignInFormProps {
    callback?: string;
    prefillEmail?: string;
}

interface ApiBody {
    error?: string;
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
export function EmailSignInForm({ callback, prefillEmail = '' }: EmailSignInFormProps) {
    const router = useRouter();
    const emailId = useId();
    const [step, setStep] = useState<'email' | 'code'>('email');
    const [email, setEmail] = useState(prefillEmail);
    const [challengeId, setChallengeId] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [codeAttempt, setCodeAttempt] = useState(0);

    const send = async (isResend: boolean) => {
        setBusy(true);
        setError(null);
        const { status, body } = await postJson('/api/auth/email/start', { email, callback });
        setBusy(false);
        if (status === 200 && body.challengeId) {
            setChallengeId(body.challengeId);
            setStep('code');
            setCodeAttempt(attempt => attempt + 1);
            return;
        }
        if (status === 429 && body.retryAfter) {
            setError(isResend ? tooManyCodesMessage(body.retryAfter) : quotaMessage(body.retryAfter));
            return;
        }
        if (status === 400) {
            setError('Enter a valid email address.');
            return;
        }
        setError("Sign-in isn't available right now. Try again in a minute.");
    };

    const verify = async (code: string) => {
        if (!challengeId) return;
        setBusy(true);
        setError(null);
        const { status, body } = await postJson('/api/auth/email/verify', { challengeId, code });
        if (status === 200 && body.next) {
            router.push(body.next);
            return;
        }
        setBusy(false);
        setCodeAttempt(attempt => attempt + 1);
        setError(verifyErrorMessage(body.error, body.retryAfter));
    };

    if (step === 'code') {
        return (
            <div className="space-y-6">
                <div className="space-y-2">
                    <h2 className="text-lg font-semibold text-foreground">Check your inbox</h2>
                    <p className="text-sm text-foreground">
                        We sent a sign-in code to {email}. It expires in 15 minutes.
                    </p>
                </div>
                {error ? <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p> : null}
                <CodeField key={codeAttempt} autoFocus onComplete={(code) => { void verify(code); }} />
                <div className="flex flex-wrap gap-2">
                    <Button type="button" variant="outline" disabled={busy} onClick={() => { void send(true); }}>
                        Resend code
                    </Button>
                    <Button type="button" variant="outline" disabled={busy} onClick={() => { setStep('email'); setError(null); }}>
                        Use a different email
                    </Button>
                </div>
            </div>
        );
    }

    return (
        <form
            className="space-y-4"
            onSubmit={(event) => {
                event.preventDefault();
                void send(false);
            }}
        >
            <div className="space-y-2">
                <Label htmlFor={emailId}>Email</Label>
                <Input
                    id={emailId}
                    name="email"
                    type="email"
                    autoComplete="email"
                    inputMode="email"
                    required
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                />
            </div>
            {error ? <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p> : null}
            <Button type="submit" disabled={busy} className="w-full">Email me a sign-in code</Button>
        </form>
    );
}
