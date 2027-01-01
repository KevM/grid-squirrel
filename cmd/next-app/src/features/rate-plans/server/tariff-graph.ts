import type { PoolClient } from 'pg';
import type { Tariff, TariffSchedule, TariffSeason, TariffSource } from '@/lib/db-types';
import { tariffContentHash, type ParsedTariff } from '@/lib/importer/tariff-parser';

export async function insertTariffGraph(
  client: PoolClient,
  siteId: string,
  parsed: ParsedTariff,
  source: TariffSource,
  createdByUserId: string | null,
  isCurrent: boolean,
  contentHash = tariffContentHash(parsed)
): Promise<number> {
  const verRes = await client.query<{ next: number }>(
    'SELECT COALESCE(MAX(version), 0) + 1 AS next FROM "Tariff" WHERE site_id = $1 AND name = $2',
    [siteId, parsed.name]
  );
  const tariffId = (await client.query<{ id: number }>(
    `INSERT INTO "Tariff"(site_id, name, version, is_current, content_hash, source, created_by_user_id, updated)
     VALUES ($1, $2, $3, $4, $5, $6, $7, NOW()) RETURNING id`,
    [siteId, parsed.name, verRes.rows[0].next, isCurrent, contentHash, source, createdByUserId]
  )).rows[0].id;

  for (const season of parsed.seasons) {
    const seasonId = (await client.query<{ id: number }>(
      `INSERT INTO "TariffSeason"(tariff_id, name, from_month, from_day, to_month, to_day, buy_rate, sell_rate)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [tariffId, season.name, season.from_month, season.from_day, season.to_month, season.to_day, season.buy_rate, season.sell_rate]
    )).rows[0].id;
    for (const sch of season.schedules) {
      await client.query(
        `INSERT INTO "TariffSchedule"(season_id, name, buy_rate, sell_rate, from_day_of_week, to_day_of_week, from_hour, from_minute, to_hour, to_minute)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [seasonId, sch.name, sch.buy_rate, sch.sell_rate, sch.from_day_of_week, sch.to_day_of_week, sch.from_hour, sch.from_minute, sch.to_hour, sch.to_minute]
      );
    }
  }
  return tariffId;
}

export async function hydrateTariffs(
  queryable: { query: PoolClient['query'] },
  tariffIds: number[]
): Promise<Map<number, Tariff>> {
  const map = new Map<number, Tariff>();
  if (tariffIds.length === 0) return map;

  // Sequential on purpose: callers pass transaction clients, which must not run two queries at once.
  const tariffsRes = await queryable.query<Tariff>(
    'SELECT id, site_id, updated, name, version, is_current, content_hash, source, created_by_user_id, plan_name, plan_code FROM "Tariff" WHERE id = ANY($1::int[])',
    [tariffIds]
  );
  const seasonsRes = await queryable.query<TariffSeason>(
    'SELECT id, tariff_id, name, from_month, from_day, to_month, to_day, buy_rate, sell_rate FROM "TariffSeason" WHERE tariff_id = ANY($1::int[]) ORDER BY id ASC',
    [tariffIds]
  );
  const seasonIds = seasonsRes.rows.map(s => Number(s.id));
  const schedulesRes = seasonIds.length > 0
    ? await queryable.query<TariffSchedule>(
      `SELECT ts.id, ts.season_id, ts.name,
              COALESCE(ts.buy_rate, s.buy_rate) AS buy_rate,
              COALESCE(ts.sell_rate, s.sell_rate) AS sell_rate,
              ts.from_day_of_week, ts.from_hour, ts.from_minute,
              ts.to_day_of_week, ts.to_hour, ts.to_minute
       FROM "TariffSchedule" ts
       JOIN "TariffSeason" s ON ts.season_id = s.id
       WHERE ts.season_id = ANY($1::int[])
       ORDER BY ts.id ASC`,
      [seasonIds]
    )
    : { rows: [] as TariffSchedule[] };

  const schedulesBySeason = new Map<number, TariffSchedule[]>();
  for (const row of schedulesRes.rows) {
    const sid = Number(row.season_id);
    const list = schedulesBySeason.get(sid) ?? [];
    list.push({
      id: Number(row.id),
      season_id: sid,
      name: row.name,
      buy_rate: row.buy_rate === null ? null : Number(row.buy_rate),
      sell_rate: row.sell_rate === null ? null : Number(row.sell_rate),
      from_day_of_week: row.from_day_of_week === null ? null : Number(row.from_day_of_week),
      from_hour: row.from_hour === null ? null : Number(row.from_hour),
      from_minute: row.from_minute === null ? null : Number(row.from_minute),
      to_day_of_week: row.to_day_of_week === null ? null : Number(row.to_day_of_week),
      to_hour: row.to_hour === null ? null : Number(row.to_hour),
      to_minute: row.to_minute === null ? null : Number(row.to_minute),
    });
    schedulesBySeason.set(sid, list);
  }

  const seasonsByTariff = new Map<number, TariffSeason[]>();
  for (const row of seasonsRes.rows) {
    const tid = Number(row.tariff_id);
    const sid = Number(row.id);
    const list = seasonsByTariff.get(tid) ?? [];
    list.push({
      id: sid,
      tariff_id: tid,
      name: row.name,
      from_month: Number(row.from_month),
      from_day: Number(row.from_day),
      to_month: Number(row.to_month),
      to_day: Number(row.to_day),
      buy_rate: Number(row.buy_rate),
      sell_rate: Number(row.sell_rate),
      schedules: schedulesBySeason.get(sid) ?? [],
    });
    seasonsByTariff.set(tid, list);
  }

  for (const row of tariffsRes.rows) {
    const tid = Number(row.id);
    map.set(tid, {
      ...row,
      id: tid,
      version: row.version === undefined ? undefined : Number(row.version),
      seasons: seasonsByTariff.get(tid) ?? [],
    });
  }
  return map;
}
