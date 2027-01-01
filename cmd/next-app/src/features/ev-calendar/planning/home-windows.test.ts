import { expect, it } from 'vitest';
import { chargeableGaps, maxContiguousHomeDurationSec, orderAbsences } from './home-windows';

it('merges absences, blocks holes in pricing and rejects sub-five-minute gaps', () => {
    const blocked = orderAbsences([
        { startSec: 1200, endSec: 2700 },
        { startSec: 600, endSec: 1800 },
        { startSec: 2900, endSec: 3100 },
    ]);
    expect(chargeableGaps(0, 4000, blocked)).toEqual([[0, 600], [3100, 4000]]);
    expect(maxContiguousHomeDurationSec(0, 4000, blocked)).toBe(900);
});

it('keeps short durations for capacity checks but requires five minutes for edits', () => {
    const blocked = orderAbsences([{ startSec: -30, endSec: 10 }, { startSec: 310, endSec: 900 }]);
    expect(maxContiguousHomeDurationSec(0, 309, blocked)).toBe(299);
    expect(chargeableGaps(0, 309, blocked)).toEqual([]);
    expect(chargeableGaps(0, 310, blocked)).toEqual([[10, 310]]);
    expect(chargeableGaps(310, 900, blocked)).toEqual([]);
    expect(chargeableGaps(900, 1200, blocked)).toEqual([[900, 1200]]);
});
