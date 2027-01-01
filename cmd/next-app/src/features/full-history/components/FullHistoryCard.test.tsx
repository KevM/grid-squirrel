// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HistoryAccess } from '@/features/full-history/contracts/history-access-contract';
import { FullHistoryCard } from './FullHistoryCard';
import { HISTORY_POLL_MS } from '../use-history-access';
import { dismissOffer, doneNoticeKey, isOfferDismissed, offerDismissedKey, safeStorage } from '../notice-storage';

const { refreshMock } = vi.hoisted(() => ({ refreshMock: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: refreshMock }) }));

function access(overrides: Partial<HistoryAccess>): HistoryAccess {
  return {
    state: 'available', activeDays: 10, daysNeeded: 7, availableOn: null, blockedBy: null,
    historyStart: '2023-03-14', loadedBack: null, progress: null, completedAt: null, ...overrides,
  };
}

function memoryStorage(): Storage {
  const items = new Map<string, string>();
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => { items.set(key, value); },
    removeItem: (key: string) => { items.delete(key); },
    clear: () => items.clear(),
    key: () => null,
    get length() { return items.size; },
  } as Storage;
}

describe('FullHistoryCard', () => {
  it('offers the full history with a Load history button when available', () => {
    const html = renderToStaticMarkup(<FullHistoryCard siteId="site-1" access={access({})} installed="2023-03-14" />);
    expect(html).toContain('Load your full history');
    expect(html).toContain('Bring in your energy history back to Mar 2023');
    expect(html).toContain('Load history');
    expect(html).toContain('Dismiss');
  });

  it('shows a quiet loading line with the percent done instead of the offer while loading', () => {
    const html = renderToStaticMarkup(<FullHistoryCard siteId="site-1" installed="2023-03-14"
      access={access({ state: 'loading', progress: 0.4 })} />);
    expect(html).toContain('Loading history, about 40% done. This can take up to a day.');
    expect(html).not.toContain('Load history');
  });

  it('renders no finish notice on the server, where storage is not read', () => {
    const html = renderToStaticMarkup(<FullHistoryCard siteId="site-1" installed="2023-03-14"
      access={access({ state: 'covered', completedAt: '2026-12-10T12:00:00.000Z', loadedBack: '2023-03-14' })} />);
    expect(html).toBe('');
  });

  it('renders nothing when locked or covered', () => {
    expect(renderToStaticMarkup(<FullHistoryCard siteId="site-1" installed="2023-03-14" access={access({ state: 'locked', activeDays: 3 })} />)).toBe('');
    expect(renderToStaticMarkup(<FullHistoryCard siteId="site-1" installed="2023-03-14" access={access({ state: 'covered' })} />)).toBe('');
    expect(renderToStaticMarkup(<FullHistoryCard siteId="site-1" installed="2023-03-14" access={null} />)).toBe('');
  });
});

/** Makes the localStorage property throw, as a blocked browser does. Returns the restore function. */
function blockLocalStorage(): () => void {
  const original = Object.getOwnPropertyDescriptor(window, 'localStorage');
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    get() { throw new DOMException('denied', 'SecurityError'); },
  });
  return () => {
    if (original) Object.defineProperty(window, 'localStorage', original);
  };
}

describe('safeStorage', () => {
  let restore: () => void = () => undefined;
  afterEach(() => restore());

  it('returns null when reading localStorage throws (storage blocked)', () => {
    restore = blockLocalStorage();
    expect(safeStorage()).toBeNull();
    expect(isOfferDismissed(safeStorage(), 'site-1')).toBe(false);
    expect(() => dismissOffer(safeStorage(), 'site-1')).not.toThrow();
  });
});

describe('FullHistoryCard in the browser', () => {
  beforeEach(() => {
    window.localStorage.clear();
    refreshMock.mockReset();
  });
  let restore: () => void = () => undefined;
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    restore();
  });

  const availableCard = () => render(<FullHistoryCard siteId="site-1" access={access({})} installed="2023-03-14" />);

  it('still renders the offer when reading localStorage throws', () => {
    restore = blockLocalStorage();
    availableCard();
    expect(screen.getByText('Load your full history')).toBeTruthy();
  });

  it('posts the opt-in on Load history, then refreshes the page', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ version: 1, access: null }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    availableCard();
    fireEvent.click(screen.getByRole('button', { name: 'Load history' }));
    await waitFor(() => expect(refreshMock).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledWith('/api/site/site-1/history/opt-in', { method: 'POST', credentials: 'include' });
  });

  it('shows an alert and does not refresh when the opt-in fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 500 })));
    availableCard();
    fireEvent.click(screen.getByRole('button', { name: 'Load history' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('Loading didn’t start. Try again.');
    expect(refreshMock).not.toHaveBeenCalled();
  });

  it('hides the offer on Dismiss and persists the dismissal for that site', () => {
    availableCard();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText('Load your full history')).toBeNull();
    expect(window.localStorage.getItem('pwusage:full-history-offer-dismissed:site-1')).toBe('1');
  });

  it('shows the other site’s offer when the same card switches sites', () => {
    const { rerender } = availableCard();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    rerender(<FullHistoryCard siteId="site-2" access={access({})} installed="2023-03-14" />);
    expect(screen.getByRole('button', { name: 'Load history' })).toBeTruthy();
  });

  it('keeps the dismissed offer hidden on the next render', () => {
    window.localStorage.setItem('pwusage:full-history-offer-dismissed:site-1', '1');
    availableCard();
    expect(screen.queryByText('Load your full history')).toBeNull();
  });
});

describe('offer dismissal', () => {
  it('keys the dismissal per site', () => {
    expect(offerDismissedKey('site-1')).toBe('pwusage:full-history-offer-dismissed:site-1');
  });

  it('persists a dismissal for that site only', () => {
    const storage = memoryStorage();
    expect(isOfferDismissed(storage, 'site-1')).toBe(false);
    dismissOffer(storage, 'site-1');
    expect(isOfferDismissed(storage, 'site-1')).toBe(true);
    expect(isOfferDismissed(storage, 'site-2')).toBe(false);
  });

  it('treats unavailable storage as not dismissed', () => {
    const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } } as unknown as Storage;
    expect(isOfferDismissed(broken, 'site-1')).toBe(false);
    expect(() => dismissOffer(broken, 'site-1')).not.toThrow();
  });
});

/** A polled access state, as the access route returns it. */
function pollResponse(overrides: Partial<HistoryAccess>): Response {
  return new Response(JSON.stringify({ version: 1, access: access(overrides) }), { status: 200 });
}

/** Lets the pending promises and effects settle under fake timers. */
async function settle(): Promise<void> {
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
}

function setVisibility(state: 'visible' | 'hidden'): () => void {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  return () => { delete (document as unknown as Record<string, unknown>).visibilityState; };
}

describe('FullHistoryCard live refresh', () => {
  const pollUrl = '/api/site/site-1/history/access';
  let restoreVisibility: () => void = () => undefined;
  let restore: () => void = () => undefined;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-12T12:00:00.000Z'));
    window.localStorage.clear();
    refreshMock.mockReset();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    restoreVisibility();
    restore();
    restoreVisibility = () => undefined;
    restore = () => undefined;
  });

  it('does not overlap a visibility refresh with an unfinished poll', async () => {
    const pending = Promise.withResolvers<Response>();
    const fetchMock = vi.fn(() => pending.promise);
    vi.stubGlobal('fetch', fetchMock);
    restoreVisibility = setVisibility('visible');
    render(<FullHistoryCard siteId="site-1" installed="2023-03-14" access={access({ state: 'loading' })} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(HISTORY_POLL_MS); });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    pending.resolve(pollResponse({ state: 'loading' }));
    await settle();
    await act(async () => { await vi.advanceTimersByTimeAsync(HISTORY_POLL_MS); });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('polls the access state every 90 seconds while loading', async () => {
    const fetchMock = vi.fn(async () => pollResponse({ state: 'loading', progress: 0.5 }));
    vi.stubGlobal('fetch', fetchMock);
    render(<FullHistoryCard siteId="site-1" installed="2023-03-14" access={access({ state: 'loading', progress: 0.4 })} />);

    await act(async () => { await vi.advanceTimersByTimeAsync(HISTORY_POLL_MS - 1); });
    expect(fetchMock).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(fetchMock).toHaveBeenCalledWith(pollUrl, { credentials: 'include' });
    await act(async () => { await vi.advanceTimersByTimeAsync(HISTORY_POLL_MS); });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.getByText('Loading history, about 50% done. This can take up to a day.')).toBeTruthy();
  });

  it('does not poll a card that is not loading', async () => {
    const fetchMock = vi.fn(async () => pollResponse({}));
    vi.stubGlobal('fetch', fetchMock);
    render(<FullHistoryCard siteId="site-1" installed="2023-03-14" access={access({})} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(HISTORY_POLL_MS * 5); });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('stops polling on unmount', async () => {
    const fetchMock = vi.fn(async () => pollResponse({ state: 'loading' }));
    vi.stubGlobal('fetch', fetchMock);
    const { unmount } = render(<FullHistoryCard siteId="site-1" installed="2023-03-14" access={access({ state: 'loading' })} />);
    unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(HISTORY_POLL_MS * 3); });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('skips the poll while the tab is hidden, then reads at once when it is shown again', async () => {
    const fetchMock = vi.fn(async () => pollResponse({ state: 'loading' }));
    vi.stubGlobal('fetch', fetchMock);
    restoreVisibility = setVisibility('hidden');
    render(<FullHistoryCard siteId="site-1" installed="2023-03-14" access={access({ state: 'loading' })} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(HISTORY_POLL_MS); });
    expect(fetchMock).not.toHaveBeenCalled();

    restoreVisibility();
    restoreVisibility = setVisibility('visible');
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('refreshes the page once the polled state is covered', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => pollResponse({ state: 'covered', loadedBack: '2023-03-14' })));
    render(<FullHistoryCard siteId="site-1" installed="2023-03-14" access={access({ state: 'loading' })} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(HISTORY_POLL_MS); });
    expect(refreshMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Loading history/)).toBeNull();
  });

  it('keeps polling and does not refresh when the poll fails', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 500 }));
    vi.stubGlobal('fetch', fetchMock);
    render(<FullHistoryCard siteId="site-1" installed="2023-03-14" access={access({ state: 'loading' })} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(HISTORY_POLL_MS); });
    expect(refreshMock).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(HISTORY_POLL_MS); });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('shows the finish notice once, then remembers it on this device', async () => {
    const completedAt = '2026-12-10T12:00:00.000Z';
    vi.stubGlobal('fetch', vi.fn(async () => pollResponse({ state: 'covered', loadedBack: '2023-03-14', completedAt })));
    const { unmount } = render(<FullHistoryCard siteId="site-1" installed="2023-03-14" access={access({ state: 'loading' })} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(HISTORY_POLL_MS); });
    expect(screen.getByRole('status').textContent).toBe('All your history is loaded, back to Mar 2023.');
    expect(window.localStorage.getItem(doneNoticeKey('site-1'))).toBe(completedAt);

    unmount();
    vi.stubGlobal('fetch', vi.fn());
    render(<FullHistoryCard siteId="site-1" installed="2023-03-14" access={access({ state: 'covered', loadedBack: '2023-03-14', completedAt })} />);
    await settle();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('shows the finish notice for a walk completed within 30 days', async () => {
    render(<FullHistoryCard siteId="site-1" installed="2023-03-14"
      access={access({ state: 'covered', loadedBack: '2023-03-14', completedAt: '2026-11-12T12:00:00.000Z' })} />);
    await settle();
    expect(screen.getByRole('status').textContent).toBe('All your history is loaded, back to Mar 2023.');
  });

  it('does not show a finish notice for a walk completed more than 30 days ago', async () => {
    render(<FullHistoryCard siteId="site-1" installed="2023-03-14"
      access={access({ state: 'covered', loadedBack: '2023-03-14', completedAt: '2026-11-11T11:59:59.000Z' })} />);
    await settle();
    expect(screen.queryByRole('status')).toBeNull();
    expect(window.localStorage.getItem(doneNoticeKey('site-1'))).toBeNull();
  });

  it('shows no finish notice when covered without a completion time, or when storage is blocked', async () => {
    const { unmount } = render(<FullHistoryCard siteId="site-1" installed="2023-03-14"
      access={access({ state: 'covered', loadedBack: '2023-03-14' })} />);
    await settle();
    expect(screen.queryByRole('status')).toBeNull();
    unmount();

    restore = blockLocalStorage();
    render(<FullHistoryCard siteId="site-1" installed="2023-03-14"
      access={access({ state: 'covered', loadedBack: '2023-03-14', completedAt: '2026-12-10T12:00:00.000Z' })} />);
    await settle();
    expect(screen.queryByRole('status')).toBeNull();
  });
});
