'use client';

import { useState } from 'react';
import { EmailSignInForm } from '@/components/auth/EmailSignInForm';
import { Button } from '@/components/ui/Button';

interface SignInEmailProps {
    confirmedEmail: string | null;
    suggestedEmail?: string | null;
    callback?: string;
}

export function SignInEmail({ confirmedEmail, suggestedEmail, callback }: SignInEmailProps) {
    // The confirmation gate already asked the user to choose Confirm email.
    const [editing, setEditing] = useState(Boolean(callback && !confirmedEmail));
    const [updated, setUpdated] = useState(false);
    const action = confirmedEmail ? 'Change email' : suggestedEmail ? 'Confirm email' : 'Add email';

    return (
        <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                    <h2 className="font-medium">
                        {confirmedEmail || editing || !suggestedEmail ? 'Sign-in email' : 'Suggested sign-in email'}
                    </h2>
                    {(confirmedEmail || (!editing && suggestedEmail)) && (
                        <p className="break-all">{confirmedEmail ?? suggestedEmail}</p>
                    )}
                </div>
                <Button type="button" size="sm" variant="outline" aria-expanded={editing}
                    onClick={() => { setUpdated(false); setEditing(!editing); }}>
                    {editing ? 'Cancel' : action}
                </Button>
            </div>
            {editing && (
                <EmailSignInForm
                    purpose="email_change"
                    callback={callback}
                    prefillEmail={confirmedEmail ? '' : suggestedEmail ?? ''}
                    onUpdated={() => { setEditing(false); setUpdated(true); }}
                />
            )}
            <p role="status" className="empty:sr-only">{updated ? 'Sign-in email updated.' : ''}</p>
        </div>
    );
}
