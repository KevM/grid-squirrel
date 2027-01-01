import { useEffect, useState } from 'react';

const READ_KEY = 'last_news_read';
const CHECK_INTERVAL = 3 * 60 * 60 * 1000;

function readTimestamp() {
    try {
        return Number(localStorage.getItem(READ_KEY)) || 0;
    } catch {
        return 0;
    }
}

/** Both responsive menus share one check and one read timestamp. */
export function useHeaderNews(enabled: boolean) {
    const [latest, setLatest] = useState(0);
    const [lastRead, setLastRead] = useState(0);

    useEffect(() => {
        if (!enabled) return;
        const controller = new AbortController();
        async function check() {
            try {
                const response = await fetch('/api/announcements?latest=true', { signal: controller.signal });
                if (!response.ok) return;
                const item = await response.json() as { created_at?: string } | null;
                if (controller.signal.aborted) return;
                const stored = readTimestamp();
                setLastRead(previous => Math.max(previous, stored));
                setLatest(item?.created_at ? Date.parse(item.created_at) : 0);
            } catch (error) {
                if (!controller.signal.aborted) console.error(error);
            }
        }
        void check();
        const timer = setInterval(check, CHECK_INTERVAL);
        return () => {
            controller.abort();
            clearInterval(timer);
        };
    }, [enabled]);

    function markRead() {
        const now = Date.now();
        setLastRead(now);
        try {
            localStorage.setItem(READ_KEY, String(now));
        } catch {
            // The marker still clears for this visit when storage is unavailable.
        }
    }

    return { hasNew: enabled && latest > lastRead, markRead };
}
