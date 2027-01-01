// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
import { publishHistoryChange, subscribeToHistoryChanges } from './history-events';

it('delivers changed days only to active listeners for the same site', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeToHistoryChanges('home', listener);
    publishHistoryChange('other', ['2026-10-01']);
    publishHistoryChange('home', ['2026-10-02']);
    unsubscribe();
    publishHistoryChange('home', ['2026-10-03']);
    expect(listener).toHaveBeenCalledExactlyOnceWith(['2026-10-02']);
});
