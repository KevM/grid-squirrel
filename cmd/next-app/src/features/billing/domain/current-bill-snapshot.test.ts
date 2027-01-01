import { expect, it } from 'vitest';
import { Schedule } from '@/lib/schedule';
import { buildCurrentBillSnapshot, lastIncludedSample } from './current-bill-snapshot';

const now = new Date('2026-03-03T13:00:00Z');
const input = {
    site: { id: 'site', timezone: 'UTC', name: 'Home', internal: 'private' },
    now, cycleStart: new Date('2026-03-01'), cycleEnd: new Date('2026-04-01'),
    schedule: new Schedule([], 'UTC'), usage: [], status: 'complete' as const,
    currencyCode: null, latest: now, observedThrough: '2026-03-03T12:05:00Z',
    outlook: null, tariffReattribution: null, revision: 'rev',
    includeOutlook: false, includeLoadTimingTimeline: false,
};

it('keeps planning and the public summary on the same snapshot when imports race', () => {
    const { summary, energyDataThrough } = buildCurrentBillSnapshot(input);
    expect(energyDataThrough?.toISOString()).toBe('2026-03-03T12:00:00.000Z');
    expect(summary.sources.energyDataThrough).toBe(energyDataThrough?.toISOString());
    expect(summary.currentBill).toMatchObject({ currency: 'USD', estimatedCost: null, periods: [] });
    expect(summary.site).not.toHaveProperty('internal');
    expect(summary).not.toHaveProperty('revision');
    expect(summary).not.toHaveProperty('outlook');
});

it('uses the outlook boundary before reused usage and exposes only requested fields', () => {
    const { summary } = buildCurrentBillSnapshot({
        ...input, includeOutlook: true,
        outlook: { observedThrough: now.toISOString(), points: [], complete: true },
    });
    expect(summary.sources.energyDataThrough).toBe('2026-03-03T12:55:00.000Z');
    expect(summary.revision).toBe('rev');
    expect(summary.outlook?.complete).toBe(true);
});

it('does not project incomplete attribution', () => {
    const { summary } = buildCurrentBillSnapshot({
        ...input, revision: undefined, includeOutlook: true, status: 'incomplete-attribution',
    });
    expect(summary.loadTiming).toBeNull();
    expect(summary.outlook).toBeNull();
});

it('bounds the sample by the latest read and tolerates absent or invalid dates', () => {
    expect(lastIncludedSample(now, '2026-03-04')).toEqual(now);
    expect(lastIncludedSample(now, 'invalid')).toEqual(now);
    expect(lastIncludedSample(null)).toBeNull();
    expect(lastIncludedSample(null, now.toISOString())?.toISOString()).toBe('2026-03-03T12:55:00.000Z');
});
