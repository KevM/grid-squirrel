import { Temporal } from '@js-temporal/polyfill';
import { expect, it } from 'vitest';
import { parseFill, planDayPage } from './day-page';
import { chunkDayRange } from './day-ranges';

const today = Temporal.PlainDate.from('2024-06-30');

it('pages calendar windows across leap day and daylight saving without cutting incremental reads short', () => {
    const query = new URLSearchParams({ from: '2024-01-01', to: '2024-12-31' });
    const calendar = planDayPage(query, today);
    expect(calendar).toMatchObject({ kind: 'calendar', nextFrom: '2024-04-02' });
    query.set('changedSince', '2024-01-02T00:00:00Z');
    const incremental = planDayPage(query, today);
    expect(incremental.kind).toBe('changes');
    if (incremental.kind === 'changes') expect(incremental.through.toString()).toBe('2024-06-30');
});

it('accepts each client fill chunk and rejects an oversized combined request', () => {
    const chunks = chunkDayRange('2024-01-01', '2024-04-03');
    expect(chunks.map(chunk => parseFill(chunk)?.days)).toEqual([92, 1]);
    expect(parseFill({ from: '2024-01-01', days: 93 })).toBeNull();
});
