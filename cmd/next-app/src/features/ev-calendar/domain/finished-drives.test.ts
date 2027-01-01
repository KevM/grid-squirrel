import { describe, expect, it } from 'vitest';
import { computeFinishedDriveDeductions, mergeFinishedTripsForDeduction } from './finished-drives';

describe('finished drive deductions', () => {
    it('advances the SoC watermark when pruning an excluded finished trip with zero baseline mileage', () => {
        const now = new Date('2026-12-07T18:00:00Z');
        const deductions = computeFinishedDriveDeductions({
            cars: [{
                jobId: 'car-1',
                capacityKwh: 60,
                initialStateOfCharge: 80,
                driving: {
                    efficiencyMiPerKwh: 3,
                    chargingEfficiency: 0.9,
                    comfortFloorPct: 20,
                    dailyBaselineMiles: 0,
                    calendarTags: [],
                    isDefaultCalendarCar: true,
                },
            }],
            latestSnapshots: new Map([
                ['car-1', {
                    id: 1,
                    vehicleJobId: 'car-1',
                    socPct: 80,
                    source: 'manual',
                    confidence: 'anchored',
                    recordedAt: '2026-12-07T08:00:00Z',
                }],
            ]),
            finishedTrips: [{
                eventUidHash: 'excluded-trip',
                vehicleJobId: 'car-1',
                endAt: new Date('2026-12-07T12:00:00Z'),
                estimatedWallKwh: 20,
                excluded: true,
                skipReason: null,
            }],
            earliestSubscriptionCreatedAt: new Date('2026-12-01T00:00:00Z'),
            now,
        });

        expect(deductions).toEqual([{
            vehicleJobId: 'car-1',
            socPct: 80,
            unclampedSocPct: 80,
            recordedAt: now,
        }]);
    });

    it('deducts only the return leg when the car was anchored mid-trip', () => {
        const now = new Date('2026-12-07T18:00:00Z');
        const deductions = computeFinishedDriveDeductions({
            cars: [{
                jobId: 'car-1',
                capacityKwh: 60,
                initialStateOfCharge: 50,
                driving: {
                    efficiencyMiPerKwh: 3,
                    chargingEfficiency: 0.9,
                    comfortFloorPct: 20,
                    dailyBaselineMiles: 0,
                    calendarTags: [],
                    isDefaultCalendarCar: true,
                },
            }],
            latestSnapshots: new Map([
                ['car-1', {
                    id: 1,
                    vehicleJobId: 'car-1',
                    socPct: 50,
                    source: 'manual',
                    confidence: 'anchored',
                    recordedAt: '2026-12-07T12:00:00Z', // anchored at destination mid-event
                }],
            ]),
            finishedTrips: [{
                eventUidHash: 'round-trip',
                vehicleJobId: 'car-1',
                startAt: new Date('2026-12-07T10:00:00Z'),
                endAt: new Date('2026-12-07T14:00:00Z'),
                estimatedWallKwh: 20,
                excluded: false,
                skipReason: null,
            }],
            earliestSubscriptionCreatedAt: new Date('2026-12-01T00:00:00Z'),
            now,
        });

        // 50% - (10 wall kWh * 0.9 / 60 kWh * 100 = 15%) = 35%
        expect(deductions).toEqual([{
            vehicleJobId: 'car-1',
            socPct: 35,
            unclampedSocPct: 35,
            recordedAt: now,
        }]);
    });

    it('keeps full trip deduction when only an automatic estimated_drift snapshot was written mid-trip', () => {
        const now = new Date('2026-12-07T18:00:00Z');
        const deductions = computeFinishedDriveDeductions({
            cars: [{
                jobId: 'car-1',
                capacityKwh: 60,
                initialStateOfCharge: 80,
                driving: {
                    efficiencyMiPerKwh: 3,
                    chargingEfficiency: 0.9,
                    comfortFloorPct: 20,
                    dailyBaselineMiles: 0,
                    calendarTags: [],
                    isDefaultCalendarCar: true,
                },
            }],
            latestSnapshots: new Map([
                ['car-1', {
                    id: 2,
                    vehicleJobId: 'car-1',
                    socPct: 75,
                    source: 'estimated_drift',
                    confidence: 'estimated',
                    recordedAt: '2026-12-07T12:00:00Z', // automatic mid-trip drift snapshot
                }],
            ]),
            finishedTrips: [{
                eventUidHash: 'round-trip',
                vehicleJobId: 'car-1',
                startAt: new Date('2026-12-07T08:00:00Z'),
                endAt: new Date('2026-12-07T17:00:00Z'),
                estimatedWallKwh: 20,
                excluded: false,
                skipReason: null,
            }],
            earliestSubscriptionCreatedAt: new Date('2026-12-01T00:00:00Z'),
            now,
        });

        // Full 20 wall kWh * 0.9 = 18 kWh = 30% drop -> 75% - 30% = 45%
        expect(deductions).toEqual([{
            vehicleJobId: 'car-1',
            socPct: 45,
            unclampedSocPct: 45,
            recordedAt: now,
        }]);
    });

    it('preserves a mid-trip manual correction across an intervening baseline-drift snapshot', () => {
        const now = new Date('2026-12-07T18:00:00Z');
        const deductions = computeFinishedDriveDeductions({
            cars: [{
                jobId: 'car-1',
                capacityKwh: 60,
                initialStateOfCharge: 50,
                driving: {
                    efficiencyMiPerKwh: 3,
                    chargingEfficiency: 0.9,
                    comfortFloorPct: 20,
                    dailyBaselineMiles: 30, // 10 kWh/day = 16.67%/day
                    calendarTags: [],
                    isDefaultCalendarCar: true,
                },
            }],
            latestSnapshots: new Map([
                ['car-1', {
                    id: 3,
                    vehicleJobId: 'car-1',
                    socPct: 49.31, // after 1h baseline drift from noon 50%
                    source: 'estimated_drift',
                    confidence: 'estimated',
                    recordedAt: '2026-12-07T13:00:00Z',
                }],
            ]),
            latestConfirmedAnchors: new Map([
                ['car-1', {
                    id: 2,
                    vehicleJobId: 'car-1',
                    socPct: 50,
                    source: 'manual',
                    confidence: 'anchored',
                    recordedAt: '2026-12-07T12:00:00Z', // mid-trip manual correction
                }],
            ]),
            finishedTrips: [{
                eventUidHash: 'round-trip',
                vehicleJobId: 'car-1',
                startAt: new Date('2026-12-07T08:00:00Z'),
                endAt: new Date('2026-12-07T17:00:00Z'),
                estimatedWallKwh: 20,
                excluded: false,
                skipReason: null,
            }],
            earliestSubscriptionCreatedAt: new Date('2026-12-01T00:00:00Z'),
            now,
        });

        // 49.31% - 15% (half trip) - 3.47% (5h baseline drift) = 30.84% (not 15.84%)
        expect(deductions[0].socPct).toBeCloseTo(30.84, 1);
    });

    it('keeps full trip deduction when a detected_charge confirmation is recorded mid-trip', () => {
        // 60 kWh car at 50%, 10 wall-kWh home charge confirmed at noon (+15% -> 65%) during an
        // 08:00-17:00 trip consuming 20 wall-kWh: detected_charge does not include outbound driving,
        // so full 30% trip deduction applies -> 65% - 30% = 35% (not 50%).
        const now = new Date('2026-12-07T18:00:00Z');
        const detectedConfirm = {
            id: 2,
            vehicleJobId: 'car-1',
            socPct: 65,
            source: 'detected_charge' as const,
            confidence: 'anchored' as const,
            recordedAt: '2026-12-07T12:00:00Z',
        };
        const deductions = computeFinishedDriveDeductions({
            cars: [{
                jobId: 'car-1',
                capacityKwh: 60,
                initialStateOfCharge: 50,
                driving: {
                    efficiencyMiPerKwh: 3,
                    chargingEfficiency: 0.9,
                    calendarTags: [],
                    isDefaultCalendarCar: true,
                    comfortFloorPct: 20,
                    dailyBaselineMiles: 0,
                },
            }],
            latestSnapshots: new Map([['car-1', detectedConfirm]]),
            latestConfirmedAnchors: new Map([['car-1', detectedConfirm]]),
            finishedTrips: [{
                eventUidHash: 'trip-1',
                vehicleJobId: 'car-1',
                startAt: new Date('2026-12-07T08:00:00Z'),
                endAt: new Date('2026-12-07T17:00:00Z'),
                estimatedWallKwh: 20,
                excluded: false,
                skipReason: null,
            }],
            earliestSubscriptionCreatedAt: new Date('2026-12-06T00:00:00Z'),
            now,
        });

        expect(deductions).toEqual([{
            vehicleJobId: 'car-1',
            socPct: 35,
            unclampedSocPct: 35,
            recordedAt: now,
        }]);
    });

    it('deducts zero remaining energy for a non-final chained stop anchored mid-stop', () => {
        // 60 kWh car manually anchored at 50% at 09:30 during a 09:00-10:00 non-final chained stop
        // with 10 wall-kWh inbound driving and returnWallKwh = 0: no further driving occurs for this stop.
        const now = new Date('2026-12-07T10:01:00Z');
        const manualAnchor = {
            id: 3,
            vehicleJobId: 'car-1',
            socPct: 50,
            source: 'manual' as const,
            confidence: 'anchored' as const,
            recordedAt: '2026-12-07T09:30:00Z',
        };
        const deductions = computeFinishedDriveDeductions({
            cars: [{
                jobId: 'car-1',
                capacityKwh: 60,
                initialStateOfCharge: 50,
                driving: {
                    efficiencyMiPerKwh: 3,
                    chargingEfficiency: 0.9,
                    calendarTags: [],
                    isDefaultCalendarCar: true,
                    comfortFloorPct: 20,
                    dailyBaselineMiles: 0,
                },
            }],
            latestSnapshots: new Map([['car-1', manualAnchor]]),
            latestConfirmedAnchors: new Map([['car-1', manualAnchor]]),
            finishedTrips: [{
                eventUidHash: 'trip-chain-1',
                vehicleJobId: 'car-1',
                startAt: new Date('2026-12-07T09:00:00Z'),
                endAt: new Date('2026-12-07T10:00:00Z'),
                estimatedWallKwh: 10,
                returnWallKwh: 0,
                excluded: false,
                skipReason: null,
            }],
            earliestSubscriptionCreatedAt: new Date('2026-12-06T00:00:00Z'),
            now,
        });

        expect(deductions).toEqual([{
            vehicleJobId: 'car-1',
            socPct: 50,
            unclampedSocPct: 50,
            recordedAt: now,
        }]);
    });

    it('preserves cached vehicle attribution for completed trips when default car or tags change', () => {
        // Two 60 kWh cars at 80%; a 20 wall-kWh trip was cached under car-a, then default switched to car-b.
        // Only car-a should be deducted (to 50%); car-b must not also be deducted for the same completed event.
        const now = new Date('2026-12-07T18:00:00Z');
        const finishedTrips = mergeFinishedTripsForDeduction(
            [{
                eventUidHash: 'event-1',
                vehicleJobId: 'car-a',
                startAt: new Date('2026-12-07T09:00:00Z'),
                endAt: new Date('2026-12-07T10:00:00Z'),
                estimatedWallKwh: 20,
                excluded: false,
                skipReason: null,
            }],
            [{
                eventUidHash: 'event-1',
                vehicleJobId: 'car-b',
                startAt: new Date('2026-12-07T09:00:00Z'),
                endAt: new Date('2026-12-07T10:00:00Z'),
                estimatedWallKwh: 20,
                excluded: false,
                skipReason: null,
            }],
        );
        const driving = {
            efficiencyMiPerKwh: 3,
            chargingEfficiency: 0.9,
            calendarTags: [],
            isDefaultCalendarCar: false,
            comfortFloorPct: 20,
            dailyBaselineMiles: 0,
        };
        const deductions = computeFinishedDriveDeductions({
            cars: [
                { jobId: 'car-a', capacityKwh: 60, initialStateOfCharge: 80, driving },
                { jobId: 'car-b', capacityKwh: 60, initialStateOfCharge: 80, driving },
            ],
            latestSnapshots: new Map([
                ['car-a', { id: 1, vehicleJobId: 'car-a', socPct: 80, source: 'manual', confidence: 'anchored', recordedAt: '2026-12-07T00:00:00Z' }],
                ['car-b', { id: 2, vehicleJobId: 'car-b', socPct: 80, source: 'manual', confidence: 'anchored', recordedAt: '2026-12-07T00:00:00Z' }],
            ]),
            finishedTrips,
            earliestSubscriptionCreatedAt: new Date('2026-12-06T00:00:00Z'),
            now,
        });

        expect(deductions).toEqual([{
            vehicleJobId: 'car-a',
            socPct: 50,
            unclampedSocPct: 50,
            recordedAt: now,
        }]);

        // Stage 2: after event-1 is pruned for car-a, re-planning with an empty cache
        // under car-b must not deduct event-1 from car-b either.
        const stage2Trips = mergeFinishedTripsForDeduction(
            [],
            [{
                eventUidHash: 'event-1',
                vehicleJobId: 'car-b',
                startAt: new Date('2026-12-07T09:00:00Z'),
                endAt: new Date('2026-12-07T10:00:00Z'),
                estimatedWallKwh: 20,
                excluded: false,
                skipReason: null,
            }],
        );
        expect(stage2Trips).toEqual([]);
    });

    it('preserves cached deductions for a second car sharing an event that finishes later', () => {
        // Event tags both car-a (chained, finished at 10:00 and pruned at 10:05) and car-b (returns home at 10:30).
        // When pruning at 10:35, car-a is already processed, car-b is still in the cache, and a newly reassigned
        // car-c in planned must still be blocked.
        const carBCached = {
            eventUidHash: 'shared-event',
            vehicleJobId: 'car-b',
            startAt: new Date('2026-12-07T09:00:00Z'),
            endAt: new Date('2026-12-07T10:30:00Z'),
            estimatedWallKwh: 18,
            excluded: false,
            skipReason: null,
        };
        const merged = mergeFinishedTripsForDeduction(
            [carBCached],
            [
                {
                    eventUidHash: 'shared-event',
                    vehicleJobId: 'car-a',
                    startAt: new Date('2026-12-07T09:00:00Z'),
                    endAt: new Date('2026-12-07T10:00:00Z'),
                    estimatedWallKwh: 12,
                    excluded: false,
                    skipReason: null,
                },
                {
                    ...carBCached,
                    estimatedWallKwh: 19,
                },
                {
                    eventUidHash: 'shared-event',
                    vehicleJobId: 'car-c',
                    startAt: new Date('2026-12-07T09:00:00Z'),
                    endAt: new Date('2026-12-07T10:30:00Z'),
                    estimatedWallKwh: 19,
                    excluded: false,
                    skipReason: null,
                },
            ],
        );

        expect(merged).toHaveLength(1);
        expect(merged[0]?.vehicleJobId).toBe('car-b');
        expect(merged[0]?.estimatedWallKwh).toBe(19);
    });
});
