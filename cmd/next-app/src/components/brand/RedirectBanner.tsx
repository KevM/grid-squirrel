'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { TRANSITION_COPY, VIA_PARAM, VIA_VALUE } from '@/lib/brand';

const DISMISS_KEY = 'gridsquirrel:redirect-banner-dismissed';

function isDismissed(): boolean {
    try {
        return window.localStorage.getItem(DISMISS_KEY) !== null;
    } catch {
        return false;
    }
}

/**
 * Reassures people who arrive from the Grid Squirrel domains (`?via=gridsquirrel`) that the
 * pwusage address is right. Removes `via` from the address once seen. Marketing pages only.
 */
export function RedirectBanner() {
    const [visible, setVisible] = useState(false);

    useEffect(() => {
        const url = new URL(window.location.href);
        if (url.searchParams.get(VIA_PARAM) !== VIA_VALUE) return;
        url.searchParams.delete(VIA_PARAM);
        window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
        // Read on mount, not render: the server cannot see the URL or storage (hydration safe).
        // eslint-disable-next-line react-hooks/set-state-in-effect -- browser-only state
        if (!isDismissed()) setVisible(true);
    }, []);

    if (!visible) return null;

    const close = () => {
        setVisible(false);
        try {
            window.localStorage.setItem(DISMISS_KEY, '1');
        } catch {
            // Storage is unavailable (private mode): hide for this page only.
        }
    };

    return (
        // Fixed, not in the page flow: it mounts after hydration, and an in-flow banner would
        // push the whole page down (layout shift).
        <div role="status" className="pointer-events-none fixed inset-x-0 bottom-0 z-50 p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
            <div className="pointer-events-auto mx-auto flex max-w-xl items-center justify-between gap-4 rounded-xl border border-secondary bg-bg-muted px-4 py-3 text-sm text-foreground shadow-lg dark:border-slate-700 dark:bg-slate-800">
                <p>{TRANSITION_COPY.redirectBanner}</p>
                <Button variant="outline" size="sm" onClick={close}>
                    Close
                </Button>
            </div>
        </div>
    );
}
