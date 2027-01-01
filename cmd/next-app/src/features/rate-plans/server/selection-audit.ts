import { pool } from '@/lib/db';
import type { TariffSelectionOriginalRow, TariffSelectionRow, TariffSelectionScope, TariffSelectionVerificationRow } from '@/lib/db-types';

export interface SelectionAuditRecord {
  selection: TariffSelectionRow;
  originals: TariffSelectionOriginalRow[];
  verification: (TariffSelectionVerificationRow & { verifiedByEmail: string | null; verifiedByCurrentUser: boolean }) | null;
}

export async function loadSelectionAuditHistory(
  siteId: string,
  scope: TariffSelectionScope,
  viewerUserId: string | null
): Promise<SelectionAuditRecord[]> {
  const selectionsRes = await pool.query<TariffSelectionRow>(
    `SELECT id, site_id, scope, tariff_id, effective_from::text, effective_to::text,
            source, choice_kind, candidate_kind, selected_by_user_id,
            urdb_label, utility_name, revision_start::text, export_rate_provenance,
            holidays_use_weekend, approximation_notes, selected_content_hash,
            restored_from_selection_id, created_at
     FROM "TariffSelection"
     WHERE site_id = $1 AND scope = $2
     ORDER BY id ASC`,
    [siteId, scope]
  );
  if (selectionsRes.rows.length === 0) return [];
  const ids = selectionsRes.rows.map(r => Number(r.id));
  const [origRes, verRes] = await Promise.all([
    pool.query<TariffSelectionOriginalRow>(
      `SELECT id, selection_id, site_id, scope, effective_from::text, effective_to::text,
              original_tariff_id, original_selection_id, created_at
       FROM "TariffSelectionOriginal"
       WHERE selection_id = ANY($1::int[])
       ORDER BY effective_from ASC, id ASC`,
      [ids]
    ),
    pool.query<TariffSelectionVerificationRow & { verified_by_email: string | null }>(
      `SELECT v.id, v.selection_id, v.site_id, v.scope, v.tariff_id, v.tariff_content_hash,
              v.effective_from::text, v.effective_to::text, v.verified_by_user_id, v.verified_at,
              COALESCE(u.email, u.tesla_email) AS verified_by_email
       FROM "TariffSelectionVerification" v
       LEFT JOIN "User" u ON u.id = v.verified_by_user_id
       WHERE v.selection_id = ANY($1::int[])`,
      [ids]
    ),
  ]);

  const originalsBySel = new Map<number, TariffSelectionOriginalRow[]>();
  for (const row of origRes.rows) {
    const sid = Number(row.selection_id);
    const list = originalsBySel.get(sid) ?? [];
    list.push({
      ...row,
      id: Number(row.id),
      selection_id: sid,
      effective_from: row.effective_from.slice(0, 10),
      effective_to: row.effective_to ? row.effective_to.slice(0, 10) : null,
      original_tariff_id: Number(row.original_tariff_id),
      original_selection_id: row.original_selection_id === null ? null : Number(row.original_selection_id),
    });
    originalsBySel.set(sid, list);
  }

  const verBySel = new Map<number, SelectionAuditRecord['verification']>();
  for (const row of verRes.rows) {
    const sid = Number(row.selection_id);
    verBySel.set(sid, {
      id: Number(row.id),
      selection_id: sid,
      site_id: row.site_id,
      scope: row.scope,
      tariff_id: Number(row.tariff_id),
      tariff_content_hash: row.tariff_content_hash,
      effective_from: row.effective_from.slice(0, 10),
      effective_to: row.effective_to ? row.effective_to.slice(0, 10) : null,
      verified_by_user_id: row.verified_by_user_id,
      verified_at: row.verified_at,
      verifiedByEmail: row.verified_by_email ?? null,
      verifiedByCurrentUser: viewerUserId !== null && row.verified_by_user_id === viewerUserId,
    });
  }

  return selectionsRes.rows.map(sel => {
    const sid = Number(sel.id);
    return {
      selection: {
        ...sel,
        id: sid,
        tariff_id: Number(sel.tariff_id),
        effective_from: sel.effective_from.slice(0, 10),
        effective_to: sel.effective_to ? sel.effective_to.slice(0, 10) : null,
        revision_start: sel.revision_start ? sel.revision_start.slice(0, 10) : null,
        restored_from_selection_id: sel.restored_from_selection_id === null ? null : Number(sel.restored_from_selection_id),
      },
      originals: originalsBySel.get(sid) ?? [],
      verification: verBySel.get(sid) ?? null,
    };
  });
}
