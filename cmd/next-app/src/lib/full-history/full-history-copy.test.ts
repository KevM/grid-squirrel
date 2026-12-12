import { describe, expect, it } from 'vitest';
import type { HistoryAccess } from './history-access-contract';
import { fullHistoryCopy } from './full-history-copy';

const INSTALLED = '2023-03-14';

function access(overrides: Partial<HistoryAccess>): HistoryAccess {
  return {
    state: 'locked',
    activeDays: 0,
    daysNeeded: 7,
    availableOn: null,
    blockedBy: null,
    historyStart: '2023-03-14',
    loadedBack: null,
    ...overrides,
  };
}

const REASON = 'PWUsage is free, and loading years of Tesla data has a real cost, so it loads once you’re settled in.';

describe('fullHistoryCopy', () => {
  it('offers the history back to the install month when available', () => {
    expect(fullHistoryCopy(access({ state: 'available', activeDays: 10 }), INSTALLED)).toEqual({
      title: 'Load your full history',
      body: 'Bring in your energy history back to Mar 2023, so Savings and Payback cover every year. It loads in the background over a few hours.',
      line: null,
      reason: REASON,
      action: 'load',
    });
  });

  it('shows the loaded-back month while loading', () => {
    expect(fullHistoryCopy(access({ state: 'loading', loadedBack: '2024-03-02' }), INSTALLED)).toEqual({
      line: 'Loading history, back to Mar 2024 so far.',
      reason: REASON,
      action: null,
    });
  });

  it('shows the plain loading line before any history is stored', () => {
    expect(fullHistoryCopy(access({ state: 'loading' }), INSTALLED)).toMatchObject({
      line: 'Loading history.',
      action: null,
    });
  });

  it('asks for a reconnect while loading is blocked by Tesla', () => {
    expect(fullHistoryCopy(access({ state: 'loading', blockedBy: 'tesla' }), INSTALLED)).toMatchObject({
      line: 'Your full history loads after you reconnect Tesla.',
      action: 'reconnect',
    });
  });

  it('counts the days used while locked by the 7-day rule', () => {
    expect(fullHistoryCopy(access({ state: 'locked', activeDays: 3 }), INSTALLED)).toMatchObject({
      line: 'Your full history loads once you’ve used PWUsage on 7 days. 3 so far.',
      action: null,
    });
  });

  it('gives the date the 14-day rule lifts once the days are met', () => {
    expect(fullHistoryCopy(access({ state: 'locked', activeDays: 7, availableOn: '2026-12-15' }), INSTALLED)).toMatchObject({
      line: 'Your full history is available from Dec 15, 2026.',
      action: null,
    });
  });

  it('names the rate plan as the fix when it is the blocker', () => {
    expect(fullHistoryCopy(access({ state: 'locked', activeDays: 7, blockedBy: 'rate_plan' }), INSTALLED)).toMatchObject({
      line: 'Add your rate plan to load your full history.',
      action: 'rate_plan',
    });
  });

  it('says the history loads after reconnecting when Tesla is the blocker', () => {
    expect(fullHistoryCopy(access({ state: 'locked', activeDays: 7, blockedBy: 'tesla' }), INSTALLED)).toMatchObject({
      line: 'Your full history loads after you reconnect Tesla.',
      action: 'reconnect',
    });
  });

  it('shows no line when there is no data to load', () => {
    expect(fullHistoryCopy(access({ state: 'locked', activeDays: 7, blockedBy: 'no_data' }), INSTALLED)).toMatchObject({
      line: null,
      action: null,
    });
  });

  it('shows nothing when covered', () => {
    expect(fullHistoryCopy(access({ state: 'covered', loadedBack: '2023-03-14' }), INSTALLED)).toEqual({
      line: null,
      reason: REASON,
      action: null,
    });
  });
});
