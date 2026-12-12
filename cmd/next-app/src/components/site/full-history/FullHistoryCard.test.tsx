import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { HistoryAccess } from '@/lib/full-history/history-access-contract';
import { FullHistoryCard, dismissOffer, isOfferDismissed, offerDismissedKey } from './FullHistoryCard';
import { requestFullHistoryOptIn } from './FullHistoryNote';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => undefined }) }));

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
