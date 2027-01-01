import { expect, it } from 'vitest';
import { calendarCars } from './calendar-cars';

it('keeps configured cars in job order and respects the caller’s legacy date policy', () => {
    const car = {
        id: 'b', kind: 'car', updatedAt: '2026-02-01',
        carSettings: { capacityKwh: 60, initialStateOfCharge: 30, targetStateOfCharge: 80, chargingLevel: 'level2' },
    } as const;
    const jobs = [car, { ...car, carSettings: null }, { ...car, id: 'a', createdAt: '2026-01-01' }];
    expect(calendarCars(jobs, 'updatedAt')).toMatchObject([
        { jobId: 'b', createdAt: '2026-02-01' }, { jobId: 'a', createdAt: '2026-01-01' },
    ]);
    expect(calendarCars(jobs, 'subscription').map(car => car.createdAt)).toEqual([null, '2026-01-01']);
});
