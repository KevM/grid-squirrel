import { expect, it } from 'vitest';
import { cumulativeDriving } from './later-charges';

it('includes prior drives and all events ending at a home boundary', () => {
    const events = [
        { atSec: 1, batteryKwh: 3 },
        { atSec: 5, batteryKwh: 4 },
        { atSec: 5, batteryKwh: 2 },
        { atSec: 9, batteryKwh: 10 },
    ];
    expect(cumulativeDriving(events, [2, 4, 5, 8])).toEqual([3, 3, 9, 9]);
});

it('matches a separate chronological sum at every boundary without rescanning events', () => {
    let reads = 0;
    const events = Array.from({ length: 100 }, (_, i) => ({
        get atSec() { reads++; return i * 2; },
        batteryKwh: (i % 7) * 0.1,
    }));
    const times = Array.from({ length: 200 }, (_, i) => i);
    const used = cumulativeDriving(events, times);
    expect(reads).toBeLessThanOrEqual(events.length + times.length);
    expect(used).toEqual(times.map(time =>
        events.reduce((sum, event) => event.atSec <= time ? sum + event.batteryKwh : sum, 0),
    ));
});
