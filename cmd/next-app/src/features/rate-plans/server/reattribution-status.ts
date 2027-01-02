import type { SiteTariffReattributionRow } from '@/lib/db-types';
import type { ReattributionStatusDTO } from '../contracts/tariff-contract';

type StatusRow = Omit<SiteTariffReattributionRow, 'from_date' | 'to_date'> & {
  from_date: string | Date;
  to_date: string | Date | null;
};

export function formatDateCol(val: string | Date | null): string | null {
  if (val === null) return null;
  if (typeof val === 'string') return val.slice(0, 10);
  return val.toISOString().slice(0, 10);
}

export function reattributionStatus(row: StatusRow): ReattributionStatusDTO {
  return {
    status: row.status,
    fromDate: formatDateCol(row.from_date) ?? '',
    toDate: formatDateCol(row.to_date),
    totalDays: Number(row.total_days),
    processedDays: Number(row.processed_days),
    updatedDays: Number(row.updated_days),
    lastError: row.last_error,
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : new Date(row.updated_at).toISOString(),
  };
}

export function visibleReattributionStatus(row: StatusRow | undefined): ReattributionStatusDTO | null {
  return row && row.status !== 'idle' ? reattributionStatus(row) : null;
}
