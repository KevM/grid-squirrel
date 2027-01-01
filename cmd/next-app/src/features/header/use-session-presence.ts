import { useEffect, useRef, useState } from 'react';
import { classifyAuthResponse } from '@/lib/auth-required-client';

type SessionPresence = 'unknown' | 'signed-in' | 'signed-out';

/**
 * Whether this browser has a session, from /api/auth/status (site_auth is httpOnly, and
 * reading cookies in the layout would make cached pages dynamic). Only a definite
 * signed-out answer hides the account controls: an expired session still has a cookie
 * for Sign out to clear, and a failed check fails open.
 *
 * Email and passkey sign-in finish with a client-side navigation, so the header (mounted
 * once in the root layout) asks again on each navigation until it learns there is a
 * session. In development, recheck on navigation even after sign-in. Sign out everywhere
 * can switch accounts without remounting the header, so discard the old guide permission
 * before rendering the new page.
 */
export function useSessionPresence(enabled: boolean, pathname: string | null) {
    const [presence, setPresence] = useState<SessionPresence>('unknown');
    const [guidePath, setGuidePath] = useState<string | null>(null);
    if (guidePath !== null && guidePath !== pathname) setGuidePath(null);
    const known = useRef<SessionPresence>('unknown');
    useEffect(() => {
        if (!enabled || (known.current === 'signed-in' && process.env.NODE_ENV !== 'development')) return;
        let live = true;
        const settle = (value: SessionPresence, allowGuide = false) => {
            if (!live) return;
            known.current = value;
            setPresence(value);
            setGuidePath(allowGuide ? pathname : null);
        };
        fetch('/api/auth/status', { cache: 'no-store' })
            .then(async response => {
                if (response.status === 204 && response.headers.get('X-Style-Guide') === 'on') {
                    return settle('signed-in', true);
                }
                const reason = await classifyAuthResponse('/api/auth/status', response);
                settle(reason === 'signed-out' ? 'signed-out' : 'signed-in');
            })
            .catch(() => settle('signed-in'));
        return () => { live = false; };
    }, [enabled, pathname]);
    return { session: presence, showStyleGuide: guidePath !== null && guidePath === pathname };
}
