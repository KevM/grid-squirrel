import { describe, expect, it } from 'vitest';
import { energyDirections, powerwallDay, type Scenario } from './powerwall-day';

describe('sample day', () => {
    it.each<Scenario>(['sunny', 'winter', 'grid'])('closes the %s loop at night and wakes after first light', scenario => {
        const at = (hour: number) => powerwallDay(scenario, hour * 60);
        expect(at(20)).toMatchObject({ porch: 1, lamp: 1, awake: 0, daylight: 0 });
        expect(at(22.9)).toMatchObject({ porch: 1, lamp: 0 });
        expect(at(23.95)).toEqual(at(0));
        expect(at(0)).toMatchObject({ awake: 0, daylight: 0, porch: 0, lamp: 0 });
        expect(at(6.25).daylight).toBeGreaterThan(0);
        expect(at(6.25).awake).toBe(0);
        expect(at(9)).toMatchObject({ awake: 1, daylight: 1, porch: 0, lamp: 0 });
    });

    it('charges from the grid before the winter peak and finishes above reserve', () => {
        expect(powerwallDay('winter', 180)).toMatchObject({ charge: 22, peak: false });
        expect(powerwallDay('winter', 420)).toMatchObject({ charge: 94, peak: true });
        expect(powerwallDay('winter', 1200)).toMatchObject({ charge: 22, peak: false });
    });

    it('stores extra solar and draws on it when the porch light turns on', () => {
        expect(powerwallDay('sunny', 720).charge).toBeLessThan(92);
        expect(powerwallDay('sunny', 1080)).toMatchObject({ charge: 92, peak: true });
        expect(powerwallDay('sunny', 1110)).toMatchObject({ charge: 85, porch: 1, lamp: 0 });
        expect(powerwallDay('grid', 1110).charge).toBeNull();
    });
});

describe('energy flow paths', () => {
    it('reverses the service line as exports give way to evening imports', () => {
        expect(energyDirections('grid', 12 * 60)).toEqual({ grid: -1, battery: 0, solar: 0 });
        expect(energyDirections('grid', 18 * 60)).toEqual({ grid: 1, battery: 0, solar: 0 });
    });

    it('routes sunny charging directly from the panels and stops when charging ends', () => {
        expect(energyDirections('sunny', 9 * 60 - 1).solar).toBe(0);
        expect(energyDirections('sunny', 9 * 60).solar).toBe(1);
        expect(energyDirections('sunny', 16 * 60).solar).toBe(0);
        expect(energyDirections('sunny', 12 * 60)).toEqual({ grid: 0, battery: 0, solar: 1 });
        expect(energyDirections('sunny', 18 * 60)).toEqual({ grid: 0, battery: -1, solar: 0 });
    });

    it('connects both legs for winter charging and stops imports at Peak', () => {
        expect(energyDirections('winter', 3 * 60)).toEqual({ grid: 1, battery: 1, solar: 0 });
        expect(energyDirections('winter', 7 * 60)).toEqual({ grid: 0, battery: -1, solar: 0 });
        expect(energyDirections('winter', 20 * 60)).toEqual({ grid: 1, battery: 0, solar: 0 });
    });
});
