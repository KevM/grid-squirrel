// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HistoryAccess } from '@/lib/full-history/history-access-contract';
import { FullHistoryCard, dismissOffer, isOfferDismissed, offerDismissedKey, safeStorage } from './FullHistoryCard';
import { requestFullHistoryOptIn } from './FullHistoryNote';

const { refreshMock } = vi.hoisted(() => ({ refreshMock: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: refreshMock }) }));

function access(overrides: Partial<HistoryAccess>): HistoryAccess {
  return {
    state: 'available', activeDays: 10, daysNeeded: 7, availableOn: null, blockedBy: null,
    historyStart: '2023-03-14', loadedBack: null, ...overrides,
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

  it('shows a quiet loading line instead of the offer while loading', () => {
    const html = renderToStaticMarkup(<FullHistoryCard siteId="site-1" installed="2023-03-14"
      access={access({ state: 'loading', loadedBack: '2024-03-02' })} />);
    expect(html).toContain('Loading history, back to Mar 2024 so far.');
    expect(html).not.toContain('Load history');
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

describe('requestFullHistoryOptIn', () => {
  it('posts the opt-in for the site and reports success', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ version: 1, access: null }), { status: 200 }));
    await expect(requestFullHistoryOptIn('site-1', fetchMock)).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledWith('/api/site/site-1/history/opt-in', { method: 'POST', credentials: 'include' });
  });

  it('reports failure when the server refuses', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 500 }));
    await expect(requestFullHistoryOptIn('site-1', fetchMock)).resolves.toBe(false);
  });
});
