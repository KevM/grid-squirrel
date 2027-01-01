import type { Pool } from 'pg';
import { pool } from '@/lib/db';
import { toDate, toNullableDate } from './forecast-dates';

export type OpenMeteoSlotReservation =
  | { granted: true }
  | { granted: false; reason: 'deferred'; deferredUntil: Date }
  | { granted: false; reason: 'exhausted' };

export class OpenMeteoLedger {
  constructor(private readonly db: Pool = pool) {}

  async reserveOpenMeteoSlot(
    now: Date = new Date(),
    maxPerHour = 60,
  ): Promise<OpenMeteoSlotReservation> {
    const client = await this.db.connect();
    try {
      await client.query('BEGIN');
      await client.query('INSERT INTO "OpenMeteoRequestLedger" (id) VALUES (1) ON CONFLICT (id) DO NOTHING');
      const res = await client.query<{
        deferred_until: Date | string | null;
        request_timestamps: Array<Date | string> | null;
      }>(
        'SELECT deferred_until, request_timestamps FROM "OpenMeteoRequestLedger" WHERE id = 1 FOR UPDATE',
      );
      const row = res.rows[0];
      const deferredUntil = toNullableDate(row?.deferred_until);
      if (deferredUntil && deferredUntil.getTime() > now.getTime()) {
        await client.query('ROLLBACK');
        return { granted: false, reason: 'deferred', deferredUntil };
      }

      // Prune only expired entries. A reservation newer than this caller's `now`
      // was made by a caller that reached the lock first; dropping it would let
      // out-of-order callers exceed the shared hourly budget.
      const windowStartMs = now.getTime() - 3_600_000;
      const pruned = (row?.request_timestamps ?? [])
        .map(toDate)
        .filter(ts => Number.isFinite(ts.getTime()) && ts.getTime() > windowStartMs);

      const exhausted = pruned.length >= maxPerHour;
      const nextTimestamps = exhausted ? pruned : [...pruned, now];
      await client.query(
        `UPDATE "OpenMeteoRequestLedger"
         SET request_timestamps = $1::timestamptz[],
             updated_at = $2
         WHERE id = 1`,
        [nextTimestamps, now],
      );
      await client.query('COMMIT');
      return exhausted ? { granted: false, reason: 'exhausted' } : { granted: true };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async recordOpenMeteoDeferral(deferredUntil: Date): Promise<void> {
    await this.db.query(
      `INSERT INTO "OpenMeteoRequestLedger" (id, deferred_until, updated_at)
       VALUES (1, $1, now())
       ON CONFLICT (id) DO UPDATE SET
         deferred_until = GREATEST(COALESCE("OpenMeteoRequestLedger".deferred_until, EXCLUDED.deferred_until), EXCLUDED.deferred_until),
         updated_at = now()`,
      [deferredUntil],
    );
  }

  async isOpenMeteoDeferred(now: Date = new Date()): Promise<boolean> {
    const res = await this.db.query<{ deferred: boolean }>(
      `SELECT (deferred_until IS NOT NULL AND deferred_until > $1) AS deferred
       FROM "OpenMeteoRequestLedger"
       WHERE id = 1`,
      [now],
    );
    return Boolean(res.rows[0]?.deferred);
  }

}
