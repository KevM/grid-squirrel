'use client';

import { useEffect } from 'react';
import { SIGNED_OUT } from '@/lib/accounts/passkey-preference';

/** The server already skipped the prompt for this page. Allow it on the next visit. */
export function SignOutLanding() {
    useEffect(() => {
        try {
            document.cookie = `${SIGNED_OUT}=; Max-Age=0; Path=/; SameSite=Lax`;
        } catch {
            // The marker also expires if cookies are restricted.
        }
    }, []);
    return null;
}
