import { scheduleSelect, scheduleFromRow, type ScheduleRow } from './schedule-row';
import { billingOwnerSql } from '@/lib/utility-service-billing';
import { pool, Tariff, TariffSchedule } from '@/lib/db';

export { addTariffVersion } from './store-tesla-version';

// No is_current filter on purpose: returns ALL versions, used by the billing
// name-resolution map so historical EnergyData rows (which keep an older
// version's tariff_id) still resolve to a tariff name.
export async function getTariffsForSite(siteId: string): Promise<Tariff[]> {
  const res = await pool.query(`SELECT id, site_id, name, updated FROM "Tariff" WHERE ${billingOwnerSql()}`, [siteId]);
  return res.rows;
}

export async function getSchedulesForSite(siteId: string): Promise<TariffSchedule[]> {
  const res = await pool.query<ScheduleRow>(
    `${scheduleSelect}
     JOIN "Tariff" t ON s.tariff_id = t.id
     WHERE ${billingOwnerSql('t')}`,
    [siteId]
  );
  return res.rows.map(scheduleFromRow);
}
