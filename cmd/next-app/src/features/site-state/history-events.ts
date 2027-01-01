/** Window event History listens for, since it fetches its chart on the client. */
export const HISTORY_CHANGED_EVENT = 'pwusage:history-changed';

export interface HistoryChangedDetail {
    siteId: string;
    changedDays: string[];
}

export function publishHistoryChange(siteId: string, changedDays: string[]) {
    window.dispatchEvent(new CustomEvent<HistoryChangedDetail>(HISTORY_CHANGED_EVENT, {
        detail: { siteId, changedDays },
    }));
}

export function subscribeToHistoryChanges(siteId: string, onChange: (days: string[]) => void) {
    const listener = (event: Event) => {
        const detail = (event as CustomEvent<HistoryChangedDetail>).detail;
        if (detail?.siteId === siteId && Array.isArray(detail.changedDays)) onChange(detail.changedDays);
    };
    window.addEventListener(HISTORY_CHANGED_EVENT, listener);
    return () => window.removeEventListener(HISTORY_CHANGED_EVENT, listener);
}
