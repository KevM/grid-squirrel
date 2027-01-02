import type { Tariff } from '../db-types';
import { Schedule } from '../schedule';
import { deriveDayAttribution } from './day-attribution';

/** Scan and persistence must agree on the schedule and the day’s tariff identity. */
export function attributionForTariffs(tariffs: Tariff[], timezone: string, start: Date, end: Date) {
    return deriveDayAttribution(new Schedule(tariffs, timezone), Number(tariffs[0].id), start, end);
}
