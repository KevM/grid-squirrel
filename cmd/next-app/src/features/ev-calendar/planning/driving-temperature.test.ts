import { describe, expect, it } from 'vitest';
import { drivingAdjustments, drivingEfficiencyFactor, tripEnergy } from './driving-temperature';
import type { TripForecast } from '../contracts/calendar';

describe('driving efficiency', () => {
    it('converts Celsius to the measured Fahrenheit anchors and caps losses', () => {
        for (const value of [undefined, NaN, Infinity, -91, 61, 16, 20, 23]) expect(drivingEfficiencyFactor(value)).toBe(1);
        expect(drivingEfficiencyFactor((20 - 32) / 1.8)).toBeCloseTo(.61);
        expect(drivingEfficiencyFactor(-40)).toBe(.61);
        expect(drivingEfficiencyFactor(35)).toBe(.83);
        expect(drivingEfficiencyFactor(50)).toBe(.83);
        expect(drivingEfficiencyFactor(0)).toBeCloseTo(.727);
    });

    it('distinguishes repeated DST hours and uses the later stop instead of the chain departure', () => {
        const trip: TripForecast = {
            id: 1, vehicleJobId: 'car', subscriptionId: 'sub', displayTitle: '', eventUidHash: 'e',
            date: '2026-11-01', departAt: '2026-11-01T01:10-05:00', startAt: '2026-11-01T01:10-06:00',
            endAt: '2026-11-01T02:00-06:00', estimatedWallKwh: 20, returnWallKwh: 0, distanceMiles: 60,
            excluded: false, skipReason: null, chainedFromPrevious: true,
        };
        const hours = { [Date.parse('2026-11-01T06:00Z') / 1000]: -12, [Date.parse('2026-11-01T07:00Z') / 1000]: 35 };
        const estimates = drivingAdjustments([trip, { ...trip, id: 2, chainedFromPrevious: false }], hours);
        expect(tripEnergy(trip, 20, false, estimates).wallKwh).toBeCloseTo(20 / .83);
        expect(tripEnergy({ ...trip, id: 2 }, 20, false, estimates).wallKwh).toBeCloseTo(20 / .61);
        expect(tripEnergy(trip, 20, true, estimates).wallKwh).toBe(0);
    });
});
