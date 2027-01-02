import { Temporal } from '@js-temporal/polyfill';
import { pool, type SiteWithTariffs } from './db';
import { Schedule } from './schedule';
import { resolveTariffIdsForDates, tariffsByDate } from '@/features/rate-plans/server/tariff-date-reads';

type ProjectionSite = Pick<SiteWithTariffs, 'id' | 'tariffs' | 'timezone'>;

export async function readProjectionTariffIds(
    site: ProjectionSite,
    dates: readonly string[],
): Promise<Map<string, number | undefined>> {
    return resolveTariffIdsForDates(pool, site.id, dates, {
        tariffId: site.tariffs[0]?.id,
    });
}

/** Load only the immutable versions used by this projection. Live callers keep the ordinary site schedule. */
export async function readProjectionSchedule(site: ProjectionSite, start: Date, end: Date) {
    const localDate = (value: Date) =>
        Temporal.Instant.fromEpochMilliseconds(+value).toZonedDateTimeISO(site.timezone).toPlainDate();
    const lastDate = localDate(end);
    const dates: string[] = [];
    for (let date = localDate(start); Temporal.PlainDate.compare(date, lastDate) <= 0; date = date.add({ days: 1 })) {
        dates.push(date.toString());
    }
    const selections = await readProjectionTariffIds(site, dates);
    const byDate = await tariffsByDate(pool, selections, site.tariffs);
    return { dates, selections, schedule: new Schedule(site.tariffs, site.timezone, undefined, byDate) };
}
