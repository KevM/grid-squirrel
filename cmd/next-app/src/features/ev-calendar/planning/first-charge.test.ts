import { expect, it } from 'vitest';
import { chargePercentages, firstChargeRequirements } from './first-charge';

const hour = 3600;
const today = { tripCount: 0, firstDepartureSec: hour, dayEndSec: 4 * hour, totalBatteryKwh: 2 };
const tomorrow = { tripCount: 1, firstDepartureSec: 6 * hour, dayEndSec: 28 * hour, totalBatteryKwh: 8 };
const input = {
    demands: [today, tomorrow], d1Index: 0, nowSec: 0, unavailable: [],
    currentBatteryKwh: 3, floorKwh: 5, capacityKwh: 20, targetKwh: 16, powerKw: 2, chargingEfficiency: 1,
};

it('sizes against the first uncovered day after intervening driving', () => {
    expect(firstChargeRequirements({ ...input, currentBatteryKwh: 10, d1Index: 1 })).toMatchObject({
        recovering: false, d1DeadlineSec: 6 * hour, batteryBeforeD1: 8,
        minNeededForD1Battery: 5, desiredKwh: 8, maxAddToFullBeforeD1: 12,
    });
});

it('uses the first feasible recovery deadline without joining separate home windows', () => {
    expect(firstChargeRequirements({ ...input, powerKw: 4 }).d1DeadlineSec).toBe(hour);
    expect(firstChargeRequirements(input).d1DeadlineSec).toBe(4 * hour);
    expect(firstChargeRequirements({
        ...input, unavailable: [{ startSec: 1.5 * hour, endSec: 2.5 * hour }],
    }).d1DeadlineSec).toBe(6 * hour);
});

it('allows a day with no driving to wait for a later trip', () => {
    const empty = { ...today, totalBatteryKwh: 0 };
    const later = { ...tomorrow, firstDepartureSec: 48 * hour };
    expect(firstChargeRequirements({ ...input, demands: [empty, later] })).toMatchObject({
        emptyRecovery: true, d1DeadlineSec: 48 * hour,
    });
});

it('preserves partial percentages and bounds the displayed charge', () => {
    expect(chargePercentages(1, 2, 8)).toEqual({ fromSocPct: 12.5, toSocPct: 37.5 });
    expect(chargePercentages(-1, 9, 8)).toEqual({ fromSocPct: 0, toSocPct: 100 });
});
