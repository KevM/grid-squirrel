import { describe, expect, it } from 'vitest';
import { resolveHistoryAccess, type HistoryAccessInput } from './history-access';

const base: HistoryAccessInput = {
  today: '2026-12-10',
  historyStart: '2024-01-10',
  loadedBack: '2026-06-01',
  activeDays: 10,
  firstActiveOn: '2026-11-01',
  optedIn: false,
  walkStarted: false,
  walkFinished: false,
  blockedBy: null,
};

describe('resolveHistoryAccess', () => {
  it('is covered once the walk finished or the stored history reaches its start', () => {
    expect(resolveHistoryAccess({ ...base, walkFinished: true })).toMatchObject({ state: 'covered', blockedBy: null });
    expect(resolveHistoryAccess({ ...base, loadedBack: '2024-01-10', blockedBy: 'tesla' }))
      .toMatchObject({ state: 'covered', blockedBy: null });
  });

  it('is loading when opted in or already walking', () => {
    expect(resolveHistoryAccess({ ...base, optedIn: true })).toMatchObject({ state: 'loading' });
    expect(resolveHistoryAccess({ ...base, walkStarted: true, blockedBy: 'tesla' }))
      .toMatchObject({ state: 'loading', blockedBy: 'tesla' });
  });

  it('stays locked with the day count until 7 active days', () => {
    expect(resolveHistoryAccess({ ...base, activeDays: 3, firstActiveOn: '2026-11-01' }))
      .toMatchObject({ state: 'locked', activeDays: 3, daysNeeded: 7, availableOn: null });
  });

  it('gives the date when only the 14-day rule is left', () => {
    expect(resolveHistoryAccess({ ...base, firstActiveOn: '2026-12-01', today: '2026-12-10', activeDays: 7 }))
      .toMatchObject({ state: 'locked', availableOn: '2026-12-15' });
  });

  it('stays locked with the blocker when the walk could not start', () => {
    expect(resolveHistoryAccess({ ...base, blockedBy: 'rate_plan' }))
      .toMatchObject({ state: 'locked', blockedBy: 'rate_plan', availableOn: null });
  });

  it('names no blocker or date until the site qualifies', () => {
    expect(resolveHistoryAccess({ ...base, activeDays: 3, blockedBy: 'tesla' }))
      .toMatchObject({ state: 'locked', blockedBy: null, availableOn: null });
    expect(resolveHistoryAccess({ ...base, firstActiveOn: '2026-12-01', blockedBy: 'no_data' }))
      .toMatchObject({ state: 'locked', blockedBy: null, availableOn: '2026-12-15' });
  });

  it('is available when qualified and unblocked', () => {
    expect(resolveHistoryAccess(base)).toMatchObject({
      state: 'available', activeDays: 10, daysNeeded: 7, availableOn: null, blockedBy: null,
      historyStart: '2024-01-10', loadedBack: '2026-06-01',
    });
  });
});
