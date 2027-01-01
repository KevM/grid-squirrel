import { useSyncExternalStore } from 'react';

// The origin is fixed for the lifetime of this page and only available in the browser.
const subscribeToOrigin = () => () => {};
const browserOrigin = () => window.location.origin;
const serverOrigin = () => 'https://your-pwusage-host';

export function usePageOrigin() {
    return useSyncExternalStore(subscribeToOrigin, browserOrigin, serverOrigin);
}
