import { describe, expect, it } from 'vitest';
import { sizeCharge } from './charge-sizing';

const request = {
    earliestStartSec: 0, deadlineSec: 3600, powerKw: 4, chargingEfficiency: 1,
    initialBatteryKwh: 7, capacityKwh: 10, targetKwh: 10, batteryBeforeDeadline: 7,
    minimumKwh: 1, desiredKwh: 1, events: [{ atSec: 1800, batteryKwh: 2 }],
    initialBanks: new Map<string, number>(), billingCycleEndSec: 7200,
    awayIntervals: [{ startSec: 0, endSec: 1800 }],
    timeline: [{ start: 0, end: 3600, tariffName: 'Home', periodKey: 'night', name: 'Night', buyRate: 0.4, sellRate: 0.1 }],
};

describe('charge sizing', () => {
    it('keeps the first session when driving creates more room than the remaining time allows', () => {
        expect(sizeCharge({ ...request, resize: { kind: 'first' } })).toMatchObject({ wallKwh: 1, atStart: 5 });
    });

    it('accepts a partial recovery in the same window', () => {
        expect(sizeCharge({ ...request, resize: { kind: 'recovery', batteryAfterCover: 7 } }))
            .toMatchObject({ wallKwh: 2, atStart: 5 });
    });

    it('rejects a window that cannot meet the minimum after charging losses', () => {
        expect(sizeCharge({ ...request, desiredKwh: 2, minimumKwh: 2, chargingEfficiency: 0.9, resize: { kind: 'first' } }))
            .toBeNull();
    });
});
