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
  walkStartedFrom: null,
  walkCheckedFrom: null,
  walkFinishedAt: null,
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

  it('reports the walk progress as the share of the days from the start that are checked', () => {
    // 2023-11-28 to 2026-11-28 is 1096 days (one leap day); 2025-11-28 to 2026-11-28 is 365 of them.
    expect(resolveHistoryAccess({
      ...base, historyStart: '2023-11-28', optedIn: true, walkStartedFrom: '2026-11-28', walkCheckedFrom: '2025-11-28',
    })).toMatchObject({ state: 'loading', progress: 0.33, completedAt: null });
  });

  it('has no progress without a walk row, without a started day, or when there is nothing to walk', () => {
    expect(resolveHistoryAccess({ ...base, optedIn: true })).toMatchObject({ state: 'loading', progress: null });
    expect(resolveHistoryAccess({ ...base, walkStarted: true, walkCheckedFrom: '2026-11-01' }))
      .toMatchObject({ state: 'loading', progress: null });
    expect(resolveHistoryAccess({
      ...base, optedIn: true, historyStart: '2026-11-28', walkStartedFrom: '2026-11-28', walkCheckedFrom: '2026-11-28',
    })).toMatchObject({ progress: null });
  });

  it('clamps the progress below complete and keeps it at zero until the first day is checked', () => {
    expect(resolveHistoryAccess({
      ...base, optedIn: true, historyStart: '2023-11-28', walkStartedFrom: '2026-11-28', walkCheckedFrom: '2023-11-27',
    })).toMatchObject({ progress: 0.99 });
    expect(resolveHistoryAccess({
      ...base, optedIn: true, historyStart: '2023-11-28', walkStartedFrom: '2026-11-28', walkCheckedFrom: '2026-11-28',
    })).toMatchObject({ progress: 0 });
  });

  it('has no progress once covered', () => {
    expect(resolveHistoryAccess({
      ...base, loadedBack: '2023-11-28', historyStart: '2023-11-28', walkStartedFrom: '2026-11-28', walkCheckedFrom: '2023-11-28',
    })).toMatchObject({ state: 'covered', progress: null });
  });

  it('gives completedAt only when the walk finished', () => {
    const finishedAt = '2026-12-12T09:30:00.000Z';
    expect(resolveHistoryAccess({ ...base, walkFinished: true, walkFinishedAt: finishedAt }))
      .toMatchObject({ state: 'covered', completedAt: finishedAt });
    expect(resolveHistoryAccess({ ...base, loadedBack: '2024-01-10', blockedBy: 'tesla' }))
      .toMatchObject({ state: 'covered', completedAt: null });
    expect(resolveHistoryAccess({ ...base, walkStarted: true, walkStartedFrom: '2026-11-28', walkFinishedAt: finishedAt }))
      .toMatchObject({ state: 'loading', completedAt: null });
  });

  it('is available when qualified and unblocked', () => {
    expect(resolveHistoryAccess(base)).toMatchObject({
      state: 'available', activeDays: 10, daysNeeded: 7, availableOn: null, blockedBy: null,
      historyStart: '2024-01-10', loadedBack: '2026-06-01', progress: null, completedAt: null,
    });
  });
});
