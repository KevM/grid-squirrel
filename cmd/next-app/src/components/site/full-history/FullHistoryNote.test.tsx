import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { HistoryAccess } from '@/features/full-history/contracts/history-access-contract';
import { FullHistoryNote } from './FullHistoryNote';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => undefined }) }));

function access(overrides: Partial<HistoryAccess>): HistoryAccess {
  return {
    state: 'locked', activeDays: 3, daysNeeded: 7, availableOn: null, blockedBy: null,
    historyStart: '2023-03-14', loadedBack: '2026-11-20', progress: null, completedAt: null, ...overrides,
  };
}

const note = (props: Partial<Parameters<typeof FullHistoryNote>[0]> & { access: HistoryAccess | null }) =>
  renderToStaticMarkup(<FullHistoryNote siteId="site-1" installed="2023-03-14" {...props} />);

describe('FullHistoryNote', () => {
  it('shows the locked progress line where the history runs out', () => {
    const html = note({ access: access({}) });
    expect(html).toContain('Your full history loads once you’ve used Grid Squirrel on 7 days. 3 so far.');
    expect(html).not.toContain('Load history');
  });

  it('becomes the Load history action when available', () => {
    const html = note({ access: access({ state: 'available', activeDays: 9 }) });
    expect(html).toContain('Load history');
    expect(html).not.toContain('Your full history loads');
  });

  it('links the rate plan fix to the billing settings section', () => {
    const html = note({ access: access({ activeDays: 7, blockedBy: 'rate_plan' }) });
    expect(html).toContain('Add your rate plan to load your full history.');
    expect(html).toContain('href="/site/site-1?view=settings&amp;section=billing"');
  });

  it('links a Tesla blocker to the reconnect sign-in', () => {
    const html = note({ access: access({ activeDays: 7, blockedBy: 'tesla' }) });
    expect(html).toContain('Your full history loads after you reconnect Tesla.');
    expect(html).toContain('href="/login?callback=%2Fsite%2Fsite-1"');
  });

  it('adds the reason in the settings entry', () => {
    const html = note({ access: access({ activeDays: 7, availableOn: '2026-12-15' }), withReason: true });
    expect(html).toContain('Grid Squirrel is free, and loading years of Tesla data has a real cost, so it loads once you’re settled in.');
    expect(html).toContain('Your full history is available from Dec 15, 2026.');
  });

  it('shows no bare reason when covered or when the site has no data', () => {
    expect(note({ access: access({ state: 'covered' }), withReason: true })).toBe('');
    expect(note({ access: access({ activeDays: 7, blockedBy: 'no_data' }), withReason: true })).toBe('');
  });

  it('renders nothing when covered and no reason is asked for', () => {
    expect(note({ access: access({ state: 'covered' }) })).toBe('');
    expect(note({ access: null })).toBe('');
  });
});
