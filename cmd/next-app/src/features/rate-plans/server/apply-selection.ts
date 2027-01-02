import type { PoolClient } from 'pg';
import type {
  ExportRateProvenance,
  TariffSelectionCandidateKind,
  TariffSelectionScope,
  TariffSource,
} from '@/lib/db-types';
import { tariffContentHash } from '@/lib/importer/tariff-parser';
import type { TariffApproximationNote, TariffSeasonInput } from '@/features/rate-plans/contracts/tariff-contract';
import {
  compileSeasonsToParsedTariff,
  TariffValidationError,
  validateEffectiveDates,
  validateTariffPlanInput,
  type ExistingSpan,
} from '@/features/rate-plans/domain/tariff-timeline';
import { applyOwnerPeriod, exactOwnerPeriod, matchesBillVerification } from './selection-period';
import { insertTariffGraph } from './tariff-graph';
import { loadExistingSpans } from './tariff-period-store';
import { applyEstimatesOnClient } from './tariff-estimate-store';
import {
  stampSelectionTimelineRevisionOnClient,
  insertTariffSelectionOnClient,
} from './tariff-selection-store';
import { maxEnd, minDate } from '../domain/period-dates';
import { collectReplacedOriginalsOnClient, storeSelectionOriginalsOnClient, loadRestorationTargets } from './tariff-restoration';

export type ApplyTariffSelectionCandidate =
  | {
      kind: 'manual';
      name: string;
      seasons: TariffSeasonInput[];
      holidaysUseWeekendSchedule?: boolean;
    }
  | {
      kind: 'public';
      name: string;
      seasons: TariffSeasonInput[];
      urdbLabel: string;
      utilityName: string | null;
      revisionStart: string | null;
      exportRateProvenance: ExportRateProvenance;
      approximationNotes?: TariffApproximationNote[];
      holidaysUseWeekendSchedule?: boolean;
    }
  | {
      kind: 'restore_tesla';
      originalSelectionId: number;
    };

export interface ApplyTariffSelectionInput {
  scope: TariffSelectionScope;
  effectiveFrom: string;
  effectiveTo: string | null;
  userId: string;
  verifiedAgainstBill: boolean;
  candidate: ApplyTariffSelectionCandidate;
  candidateKindOverride?: TariffSelectionCandidateKind;
  allowMinuteResolution?: boolean;
  reviewHash?: string | null;
  referenceBatch?: { selectionIds: number[]; layoutChanged: boolean };
}

export interface ApplyTariffSelectionResult {
  selectionIds: number[];
  tariffIds: number[];
  createdNewTariffVersion: boolean;
  unchanged: boolean;
  reattributionRange: { fromDate: string; toDate: string | null } | null;
}

export async function planNameTakenAfterReplacement(
  client: Pick<PoolClient, 'query'>,
  existing: ExistingSpan[],
  siteId: string,
  name: string,
  effectiveFrom: string,
  effectiveTo: string | null,
  exceptTariffId: number | null
): Promise<boolean> {
  const targetNorm = name.trim().toLowerCase();
  const remainingTariffIds = new Set<number>();
  for (const span of existing) {
    if (span.source === 'estimated') continue;
    if (exceptTariffId !== null && span.tariffId === exceptTariffId) continue;
    const fullyReplaced =
      span.effectiveFrom >= effectiveFrom &&
      (effectiveTo === null || (span.effectiveTo !== null && span.effectiveTo <= effectiveTo));
    if (!fullyReplaced) {
      remainingTariffIds.add(span.tariffId);
    }
  }
  if (remainingTariffIds.size === 0) return false;
  const res = await client.query<{ id: number }>(
    `SELECT id FROM "Tariff" WHERE site_id = $1 AND id = ANY($2::int[]) AND lower(btrim(name)) = $3 LIMIT 1`,
    [siteId, [...remainingTariffIds], targetNorm]
  );
  return (res.rowCount ?? 0) > 0;
}

export async function applyTariffSelectionOnClient(
  client: PoolClient,
  siteId: string,
  today: string,
  input: ApplyTariffSelectionInput
): Promise<ApplyTariffSelectionResult> {
  const { scope, effectiveFrom, effectiveTo, userId, verifiedAgainstBill, candidate, reviewHash, referenceBatch } = input;
  validateEffectiveDates(effectiveFrom, effectiveTo, today);
  if (scope === 'reference' && candidate.kind === 'restore_tesla') {
    throw new TariffValidationError('Tesla restoration is only available for your rate plan.');
  }

  let existing = await loadExistingSpans(client, siteId, scope);
  const selectionIds: number[] = [];
  const createdSelectionIds: number[] = [];
  const context = { siteId, scope, userId, verifiedAgainstBill };
  const recordCreated = (id: number | null) => {
    if (id === null) return;
    selectionIds.push(id);
    createdSelectionIds.push(id);
  };
  const touchedTariffIds: number[] = [];
  let createdNewTariffVersion = false;
  let reattributionFrom: string | null = null;
  let reattributionTo: string | null = null;
  let anyTimelineChange = false;

  const trackReattribution = (from: string, to: string | null) => {
    if (scope !== 'actual') return;
    if (reattributionFrom === null) {
      reattributionFrom = from;
      reattributionTo = to;
      return;
    }
    reattributionFrom = minDate(reattributionFrom, from);
    reattributionTo = maxEnd(reattributionTo, to);
  };

  if (candidate.kind === 'restore_tesla') {
    const targets = await loadRestorationTargets(
      client,
      siteId,
      scope,
      candidate.originalSelectionId,
      effectiveFrom,
      effectiveTo
    );
    if (targets.length === 0) {
      throw new TariffValidationError('No saved Tesla rate plan exists for this date range.');
    }

    for (const target of targets) {
      const tariffId = target.original.tariffId;
      const hash = target.original.contentHash;
      if (!hash) {
        throw new TariffValidationError('Saved Tesla tariff is missing a content hash');
      }
      touchedTariffIds.push(tariffId);

      const period = {
        tariffId, tariffContentHash: hash, source: 'tesla' as const,
        effectiveFrom: target.effectiveFrom, effectiveTo: target.effectiveTo,
      };
      const exactExisting = exactOwnerPeriod(existing, period);
      if (exactExisting?.selectionId != null
        && await matchesBillVerification(client, period, exactExisting.selectionId, userId, verifiedAgainstBill)) {
        selectionIds.push(exactExisting.selectionId);
        continue;
      }

      const selectionId = await insertTariffSelectionOnClient(client, {
        siteId,
        scope,
        tariffId,
        effectiveFrom: target.effectiveFrom,
        effectiveTo: target.effectiveTo,
        source: 'tesla',
        choiceKind: 'owner',
        candidateKind: 'restore_tesla',
        selectedByUserId: userId,
        exportRateProvenance: 'tesla',
        selectedContentHash: hash,
        restoredFromSelectionId: candidate.originalSelectionId,
        reviewHash: reviewHash ?? null,
      });
      recordCreated(selectionId);
      const change = await applyOwnerPeriod(client, context, existing, period, exactExisting, selectionId);
      existing = await loadExistingSpans(client, siteId, scope);
      if (change === 'layout') {
        anyTimelineChange = true;
        trackReattribution(target.effectiveFrom, target.effectiveTo);
      }
    }
  } else {
    const validated = validateTariffPlanInput({
      name: candidate.name,
      effectiveFrom,
      effectiveTo,
      seasons: candidate.seasons,
    }, today, { allowMinuteResolution: input.allowMinuteResolution });
    const parsed = compileSeasonsToParsedTariff(validated.name, validated.seasons);
    const newHash = tariffContentHash(parsed);
    const targetSource: TariffSource = candidate.kind === 'public' ? 'estimated' : 'manual';
    const expectedUrdbRole = scope === 'actual' ? 'estimated_actual' : 'estimated_reference';

    let tariffId: number;
    if (candidate.kind === 'public') {
      const existingTariff = (await client.query<{ id: number; has_urdb: boolean }>(
        `SELECT t.id, (u.tariff_id IS NOT NULL) AS has_urdb
         FROM "Tariff" t
         LEFT JOIN "TariffUrdbSource" u ON u.tariff_id = t.id
         WHERE t.site_id = $1 AND t.source = 'estimated' AND t.name = $2 AND t.content_hash = $3
           AND (u.tariff_id IS NULL OR (u.urdb_label = $4 AND u.role IN ($5, 'owner_selection')))
         ORDER BY (u.role = $5) DESC, t.id DESC
         LIMIT 1`,
        [siteId, validated.name, newHash, candidate.urdbLabel, expectedUrdbRole]
      )).rows[0];
      if (existingTariff) {
        tariffId = Number(existingTariff.id);
        if (!existingTariff.has_urdb) {
          await client.query(
            `INSERT INTO "TariffUrdbSource" (tariff_id, site_id, role, urdb_label, start_date, end_date, start_source, revision_start, is_current_estimate)
             VALUES ($1, $2, $3, $4, $5::date, $6::date, 'urdb', $7::date, FALSE)
             ON CONFLICT (tariff_id) DO NOTHING`,
            [tariffId, siteId, expectedUrdbRole, candidate.urdbLabel, effectiveFrom, effectiveTo, candidate.revisionStart]
          );
        }
      } else {
        tariffId = await insertTariffGraph(client, siteId, parsed, 'estimated', userId, false, newHash);
        createdNewTariffVersion = true;
        await client.query(
          `INSERT INTO "TariffUrdbSource" (tariff_id, site_id, role, urdb_label, start_date, end_date, start_source, revision_start, is_current_estimate)
           VALUES ($1, $2, $3, $4, $5::date, $6::date, 'urdb', $7::date, FALSE)`,
          [tariffId, siteId, expectedUrdbRole, candidate.urdbLabel, effectiveFrom, effectiveTo, candidate.revisionStart]
        );
      }
    } else {
      const existingTariff = (await client.query<{ id: number }>(
        `SELECT id FROM "Tariff"
         WHERE site_id = $1 AND source = 'manual' AND name = $2 AND content_hash = $3
         ORDER BY id DESC LIMIT 1`,
        [siteId, validated.name, newHash]
      )).rows[0];
      const existingId = existingTariff ? Number(existingTariff.id) : null;
      if (scope === 'actual' && await planNameTakenAfterReplacement(client, existing, siteId, validated.name, effectiveFrom, effectiveTo, existingId)) {
        throw new TariffValidationError(`A rate plan named "${validated.name.trim()}" already exists. Choose a different name.`);
      }
      if (existingId !== null) {
        tariffId = existingId;
      } else {
        tariffId = await insertTariffGraph(client, siteId, parsed, 'manual', userId, false, newHash);
        createdNewTariffVersion = true;
      }
    }
    touchedTariffIds.push(tariffId);

    const period = { tariffId, tariffContentHash: newHash, source: targetSource, effectiveFrom, effectiveTo };
    const exactExisting = exactOwnerPeriod(existing, period);
    if (exactExisting && exactExisting.selectionId != null) {
      const selRes = await client.query<{
        urdb_label: string | null;
        utility_name: string | null;
        revision_start: string | null;
        export_rate_provenance: ExportRateProvenance;
        holidays_use_weekend: boolean;
      }>(
        `SELECT urdb_label, utility_name, revision_start::text, export_rate_provenance, holidays_use_weekend
         FROM "TariffSelection" WHERE id = $1`,
        [exactExisting.selectionId]
      );
      const verificationMatches = await matchesBillVerification(
        client, period, exactExisting.selectionId, userId, verifiedAgainstBill,
      );
      const curSel = selRes.rows[0];
      const expectedExport = candidate.kind === 'public' ? candidate.exportRateProvenance : 'manual';
      const expectedUrdb = candidate.kind === 'public' ? candidate.urdbLabel : null;
      const expectedUtility = candidate.kind === 'public' ? candidate.utilityName : null;
      const expectedRev = candidate.kind === 'public' ? candidate.revisionStart : null;
      const expectedHol = candidate.holidaysUseWeekendSchedule ?? true;

      const metadataMatches = Boolean(
        curSel &&
        curSel.urdb_label === expectedUrdb &&
        curSel.utility_name === expectedUtility &&
        (curSel.revision_start ? curSel.revision_start.slice(0, 10) : null) === expectedRev &&
        curSel.export_rate_provenance === expectedExport &&
        curSel.holidays_use_weekend === expectedHol
      );
      if (metadataMatches && verificationMatches) {
        return {
          selectionIds: [exactExisting.selectionId],
          tariffIds: touchedTariffIds,
          createdNewTariffVersion: false,
          unchanged: true,
          reattributionRange: null,
        };
      }
    }

    const replacedOriginals = scope === 'actual'
      ? await collectReplacedOriginalsOnClient(client, existing, effectiveFrom, effectiveTo)
      : [];
    const selectionId = await insertTariffSelectionOnClient(client, {
      siteId,
      scope,
      tariffId,
      effectiveFrom,
      effectiveTo,
      source: targetSource,
      choiceKind: 'owner',
      candidateKind: input.candidateKindOverride ?? candidate.kind,
      selectedByUserId: userId,
      urdbLabel: candidate.kind === 'public' ? candidate.urdbLabel : null,
      utilityName: candidate.kind === 'public' ? candidate.utilityName : null,
      revisionStart: candidate.kind === 'public' ? candidate.revisionStart : null,
      exportRateProvenance: candidate.kind === 'public' ? candidate.exportRateProvenance : 'manual',
      holidaysUseWeekend: candidate.holidaysUseWeekendSchedule ?? true,
      approximationNotes: candidate.kind === 'public' ? (candidate.approximationNotes ?? []) : [],
      selectedContentHash: newHash,
      reviewHash: reviewHash ?? null,
    });
    recordCreated(selectionId);
    await storeSelectionOriginalsOnClient(client, siteId, scope, selectionId, replacedOriginals);

    if (await applyOwnerPeriod(client, context, existing, period, exactExisting, selectionId) === 'layout') {
      anyTimelineChange = true;
      trackReattribution(effectiveFrom, effectiveTo);
    }
  }

  if (anyTimelineChange) {
    if (scope === 'actual') {
      const estimateChanges = (await applyEstimatesOnClient(client, siteId, today)).changed;
      for (const range of estimateChanges) {
        trackReattribution(range.from, range.to);
      }
      await client.query(
        `UPDATE "SiteUtility" SET status = 'pending', next_check_at = NULL, updated_at = now()
         WHERE site_id = $1 AND status = 'needs_plan'`,
        [siteId]
      );
    } else if (referenceBatch) {
      referenceBatch.layoutChanged = true;
    } else {
      await applyEstimatesOnClient(client, siteId, today, 'reference');
    }
  }

  const unchanged = !anyTimelineChange && createdSelectionIds.length === 0;
  if (!unchanged) {
    if (referenceBatch) {
      referenceBatch.selectionIds.push(...createdSelectionIds);
    } else {
      await stampSelectionTimelineRevisionOnClient(client, siteId, createdSelectionIds);
    }
  }

  return {
    selectionIds,
    tariffIds: [...new Set(touchedTariffIds)],
    createdNewTariffVersion,
    unchanged,
    reattributionRange: reattributionFrom !== null ? { fromDate: reattributionFrom, toDate: reattributionTo } : null,
  };
}
