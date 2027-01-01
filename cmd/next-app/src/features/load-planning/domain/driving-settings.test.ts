import { describe, expect, it } from 'vitest';
import { carDrivingSettingsChanged, parseCalendarTags, drivingWallKwh, mergeCarDrivingSettings, resolveCarDrivingSettings } from './driving-settings';
import { validateJobFields } from './jobs';

describe('EV job driving settings (calendar forecast)', () => {
    const baseCar = { capacityKwh: 77, initialStateOfCharge: 40, targetStateOfCharge: 80, chargingLevel: 'level2' as const };
    it('ignores charge edits and equivalent defaults when deciding whether to refresh trips', () => {
        const explicit = { ...baseCar, ...resolveCarDrivingSettings(baseCar), targetStateOfCharge: 95 };
        expect(carDrivingSettingsChanged(baseCar, explicit)).toBe(false);
        expect(carDrivingSettingsChanged(explicit, { ...explicit, calendarTags: [] })).toBe(false);
        expect(carDrivingSettingsChanged(baseCar, null)).toBe(true);
    });

    it.each([
        { efficiencyMiPerKwh: 3.1 }, { chargingEfficiency: 0.77 }, { isDefaultCalendarCar: true },
        { comfortFloorPct: 85 }, { dailyBaselineMiles: 87 }, { calendarTags: ['work'] },
    ])('preserves omitted fields and detects explicit changes to %j', patch => {
        const saved = { ...baseCar, ...patch };
        expect(mergeCarDrivingSettings(saved, baseCar)).toEqual(saved);
        expect(carDrivingSettingsChanged(baseCar, saved)).toBe(true);
    });

    const candidate = (carSettings: unknown) => ({
        name: 'Ioniq 5', kind: 'car', energyKwh: 30, durationHours: 4, carSettings, size: null,
    });

    it('keeps an existing saved EV job byte-for-byte when it has no driving fields', () => {
        const result = validateJobFields(candidate(baseCar));
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.value.carSettings).toEqual(baseCar);
        expect(Object.keys(result.value.carSettings!)).toEqual(Object.keys(baseCar));
    });

    it('accepts and normalizes every driving field', () => {
        const result = validateJobFields(candidate({
            ...baseCar,
            efficiencyMiPerKwh: 3.4,
            chargingEfficiency: 0.88,
            calendarTags: ['#Ioniq5', ' ionic5 ', 'IONIQ5', 'my_car-2'],
            isDefaultCalendarCar: true,
            comfortFloorPct: 25,
            dailyBaselineMiles: 8,
        }));
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.value.carSettings).toEqual({
            ...baseCar,
            efficiencyMiPerKwh: 3.4,
            chargingEfficiency: 0.88,
            calendarTags: ['ioniq5', 'ionic5', 'my_car-2'],
            isDefaultCalendarCar: true,
            comfortFloorPct: 25,
            dailyBaselineMiles: 8,
        });
    });

    it('accepts the efficiency bounds the error message names', () => {
        for (const efficiencyMiPerKwh of [0.5, 10]) {
            const result = validateJobFields(candidate({ ...baseCar, efficiencyMiPerKwh }));
            expect(result.ok).toBe(true);
        }
    });

    it('treats null efficiency as unset', () => {
        const result = validateJobFields(candidate({ ...baseCar, efficiencyMiPerKwh: null }));
        expect(result.ok && result.value.carSettings).toEqual({ ...baseCar, efficiencyMiPerKwh: null });
    });

    it.each([
        [{ efficiencyMiPerKwh: 0 }, 'Efficiency'],
        [{ efficiencyMiPerKwh: 12 }, 'Efficiency'],
        [{ chargingEfficiency: 0.4 }, 'Charging efficiency'],
        [{ chargingEfficiency: 1.2 }, 'Charging efficiency'],
        [{ calendarTags: 'ioniq5' }, 'Calendar tags'],
        [{ calendarTags: ['has space'] }, 'Calendar tags'],
        [{ calendarTags: [''] }, 'Calendar tags'],
        [{ calendarTags: Array.from({ length: 11 }, (_, i) => `t${i}`) }, 'Calendar tags'],
        [{ isDefaultCalendarCar: 'yes' }, 'default car'],
        [{ comfortFloorPct: 22 }, 'Comfort floor'],
        [{ comfortFloorPct: 95 }, 'Comfort floor'],
        [{ dailyBaselineMiles: -1 }, 'Daily miles'],
        [{ dailyBaselineMiles: 501 }, 'Daily miles'],
    ])('rejects invalid driving field %j', (patch, message) => {
        const result = validateJobFields(candidate({ ...baseCar, ...patch }));
        expect(result.ok).toBe(false);
        if (result.ok) return;
        expect(result.error).toContain(message);
    });

    it('resolves defaults for unset driving fields', () => {
        expect(resolveCarDrivingSettings(baseCar)).toEqual({
            efficiencyMiPerKwh: null,
            chargingEfficiency: 0.9,
            calendarTags: [],
            isDefaultCalendarCar: false,
            comfortFloorPct: 20,
            dailyBaselineMiles: 0,
        });
        expect(resolveCarDrivingSettings({ ...baseCar, efficiencyMiPerKwh: 3, calendarTags: ['a'] })).toMatchObject({
            efficiencyMiPerKwh: 3,
            calendarTags: ['a'],
        });
    });

    it('keeps saved driving fields when a client re-sends only the charge fields', () => {
        const saved = { ...baseCar, efficiencyMiPerKwh: 3.4, calendarTags: ['ioniq5'], comfortFloorPct: 30 };
        const fromOldClient = { ...baseCar, initialStateOfCharge: 50 };
        expect(mergeCarDrivingSettings(saved, fromOldClient)).toEqual({
            ...fromOldClient,
            efficiencyMiPerKwh: 3.4,
            calendarTags: ['ioniq5'],
            comfortFloorPct: 30,
        });
        // An explicit null clears a field; an explicit value replaces it.
        expect(mergeCarDrivingSettings(saved, { ...baseCar, efficiencyMiPerKwh: null, calendarTags: [] })).toEqual({
            ...baseCar,
            efficiencyMiPerKwh: null,
            calendarTags: [],
            comfortFloorPct: 30,
        });
        expect(mergeCarDrivingSettings(null, baseCar)).toEqual(baseCar);
    });

    it('wall kWh for a drive includes the charging loss', () => {
        expect(drivingWallKwh(34, { efficiencyMiPerKwh: 3.4, chargingEfficiency: 0.9 })).toBeCloseTo(11.111, 3);
        expect(drivingWallKwh(33, { efficiencyMiPerKwh: null, chargingEfficiency: 0.8 })).toBeCloseTo(12.5);
    });
});

it('normalizes and deduplicates tags before enforcing the editor limit', () => {
    const tags = Array.from({ length: 10 }, (_, i) => 'car-' + i);
    expect(parseCalendarTags(['#CAR-0', ...tags])).toEqual({ tags });
    expect(parseCalendarTags([...tags, 'extra'])).toHaveProperty('error');
    expect(parseCalendarTags(['a'.repeat(32)])).toEqual({ tags: ['a'.repeat(32)] });
    for (const tag of ['a'.repeat(33), '🚙', '##car', 'car!', '']) {
        expect(parseCalendarTags([tag])).toHaveProperty('error');
    }
});
