import type { TariffSchedule } from '@/lib/db-types';

// The graph and billing lookups differ in scope, but inherit rates identically.
export const scheduleSelect = `SELECT ts.id, ts.season_id, ts.name,
              COALESCE(ts.buy_rate, s.buy_rate) AS buy_rate,
              COALESCE(ts.sell_rate, s.sell_rate) AS sell_rate,
              ts.from_day_of_week, ts.from_hour, ts.from_minute,
              ts.to_day_of_week, ts.to_hour, ts.to_minute
FROM "TariffSchedule" ts
JOIN "TariffSeason" s ON ts.season_id = s.id`;

export type ScheduleRow = {
  [K in keyof TariffSchedule]: TariffSchedule[K] | string;
};

export function scheduleFromRow(row: ScheduleRow): TariffSchedule {
  return {
    id: Number(row.id),
    season_id: Number(row.season_id),
    name: row.name,
    buy_rate: row.buy_rate === null ? null : Number(row.buy_rate),
    sell_rate: row.sell_rate === null ? null : Number(row.sell_rate),
    from_day_of_week: row.from_day_of_week === null ? null : Number(row.from_day_of_week),
    from_hour: row.from_hour === null ? null : Number(row.from_hour),
    from_minute: row.from_minute === null ? null : Number(row.from_minute),
    to_day_of_week: row.to_day_of_week === null ? null : Number(row.to_day_of_week),
    to_hour: row.to_hour === null ? null : Number(row.to_hour),
    to_minute: row.to_minute === null ? null : Number(row.to_minute),
  };
}
