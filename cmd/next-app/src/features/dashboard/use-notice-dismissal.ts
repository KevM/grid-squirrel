import { useState, useSyncExternalStore } from 'react';

const noSubscription = () => () => {};
const visibleOnServer = () => false;

/** The storage key identifies a specific site notice, including the request outcome. */
export function useNoticeDismissal(key: string, scope: 'session' | 'device') {
    const [hiddenKey, setHiddenKey] = useState<string | null>(null);
    const storage = () => scope === 'device' ? localStorage : sessionStorage;
    const stored = useSyncExternalStore(noSubscription, () => {
        try { return storage().getItem(key) === '1'; } catch { return false; }
    }, visibleOnServer);

    function dismiss() {
        setHiddenKey(key);
        try { storage().setItem(key, '1'); } catch { /* Keep the in-memory dismissal. */ }
    }

    return { dismissed: hiddenKey === key || stored, dismiss };
}
