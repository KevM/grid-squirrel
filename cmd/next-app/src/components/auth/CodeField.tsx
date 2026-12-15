'use client';

import React, { useId, useState } from 'react';
import { Label } from '@/components/ui/Form';

const CODE_LENGTH = 6;

/** Keeps the digits of whatever was typed or pasted, cut to a six-digit code. */
export function normalizeCodeInput(raw: string): string {
    return raw.replace(/\D/g, '').slice(0, CODE_LENGTH);
}

interface CodeFieldProps {
    /** The visible label, named for what the code is for ("Sign-in code", "Confirmation code"). */
    label: string;
    onComplete: (code: string) => void;
    autoFocus?: boolean;
}

/**
 * The six-digit emailed code. The browser offers it from a text message or email (one-time-code
 * autofill). Pasting handles its own text, because maxlength would cut "123 456" before stripping.
 */
export function CodeField({ label, onComplete, autoFocus = false }: CodeFieldProps) {
    const id = useId();
    const [value, setValue] = useState('');

    const update = (next: string) => {
        setValue(next);
        if (next.length === CODE_LENGTH && value.length !== CODE_LENGTH) onComplete(next);
    };

    return (
        <div className="space-y-2">
            <Label htmlFor={id}>{label}</Label>
            <input
                id={id}
                name="code"
                type="text"
                autoComplete="one-time-code"
                inputMode="numeric"
                pattern="\d{6}"
                maxLength={CODE_LENGTH}
                required
                autoFocus={autoFocus}
                tabIndex={0}
                value={value}
                onChange={(event) => update(normalizeCodeInput(event.target.value))}
                onPaste={(event) => {
                    event.preventDefault();
                    update(normalizeCodeInput(event.clipboardData.getData('text')));
                }}
                className="flex h-12 w-full rounded-md border border-gray-300 dark:border-slate-700 bg-bg-base dark:bg-slate-800 px-3 text-center font-mono text-2xl tracking-[0.3em] text-gray-900 dark:text-white shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary focus-visible:border-primary"
            />
        </div>
    );
}
