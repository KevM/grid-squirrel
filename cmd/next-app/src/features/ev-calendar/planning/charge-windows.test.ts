import { describe, expect, it } from 'vitest';
import { bankKey, extendTariffTimeline } from './export-banks';
import { findBestWindow, maxWallForHomeDuration, scoreWindow } from './charge-windows';

const rate = {
    start: 0, end: 3600, tariffName: 'Home', periodKey: 'night', name: 'Night',
    buyRate: 0.4, sellRate: 0.1,
};

describe('charging windows', () => {
    it('does not spend the household export balance while comparing candidates', () => {
        const key = bankKey('Home', 'night');
        const initialBanks = new Map([[key, 2]]);
        const result = scoreWindow({
            startSec: 0, durationSec: 3600, wallKwh: 4,
            initialBanks, timeline: [rate], billingCycleEndSec: 1800,
        });
        expect(initialBanks.get(key)).toBe(2);
        expect(result?.remainingBanks.get(key)).toBe(0);
        expect(result).toMatchObject({ exportCushionKwh: 2, gridKwh: 2, cost: 1 });
    });

    it('rejects a session with even one second of unpriced energy', () => {
        expect(scoreWindow({
            startSec: 0, durationSec: 3600, wallKwh: 4, initialBanks: new Map(),
            timeline: [{ ...rate, end: 1799 }, { ...rate, start: 1800 }], billingCycleEndSec: 3600,
        })).toBeNull();
    });

    it('uses the actual rate boundary for the cheapest start and the latest priced start as baseline', () => {
        const result = findBestWindow({
            earliestStartSec: 0, deadlineSec: 3600, powerKw: 4, wallKwh: 1,
            timeline: [{ ...rate, end: 700 }, { ...rate, start: 700, end: 1600, buyRate: 0.1 },
                { ...rate, start: 1600 }],
            initialBanks: new Map(), billingCycleEndSec: 3600,
        });
        expect(result?.best).toMatchObject({ startSec: 700, cost: 0.1 });
        expect(result?.baseline).toMatchObject({ startSec: 2700, cost: 0.4 });
    });

    it('never rounds capacity past the time available', () => {
        expect(maxWallForHomeDuration(299, 7)).toBe(0);
        expect(maxWallForHomeDuration(300, 7)).toBe(0.5833);
    });

    it('clips a repeated weekly rate at the forecast horizon', () => {
        const week = 7 * 86400;
        expect(extendTariffTimeline([rate], week + 900)).toEqual([
            rate, { ...rate, start: week, end: week + 900 },
        ]);
    });
});

describe('candidate rate traversal', () => {
    it('skips expired rates instead of re-reading the whole timeline per candidate', () => {
        let reads = 0;
        const timeline = Array.from({ length: 96 }, (_, i) => ({
            ...rate, start: i * 1800, get end() { reads++; return (i + 1) * 1800; },
        }));
        const result = findBestWindow({
            earliestStartSec: 0, deadlineSec: 96 * 1800, powerKw: 4, wallKwh: 2,
            timeline, initialBanks: new Map(), billingCycleEndSec: 96 * 1800,
        });
        expect(result?.best.startSec).toBe(0);
        expect(result?.baseline.startSec).toBe(95 * 1800);
        expect(reads).toBeLessThan(6 * timeline.length);
    });

    it('matches exhaustive pricing across a rate change, gap and billing cutoff', () => {
        const timeline = [
            { ...rate, start: 5400, end: 9000, buyRate: 0.2 },
            { ...rate, start: 0, end: 1800 },
            { ...rate, start: 1800, end: 3600, buyRate: 0.1 },
        ];
        const params = { timeline, wallKwh: 4, billingCycleEndSec: 2700, initialBanks: new Map([[bankKey('Home', 'night'), 2]]) };
        const result = findBestWindow({ ...params, earliestStartSec: 0, deadlineSec: 9000, powerKw: 4 });
        const first = scoreWindow({ ...params, startSec: 0, durationSec: 3600 });
        const last = scoreWindow({ ...params, startSec: 5400, durationSec: 3600 });
        expect(result).toEqual({ best: first, baseline: last });
    });
});
