import { BatteryHoldRepo, type ReserveCheck, type ReserveResult } from './battery-hold-repo';
import { createSiteTeslaClient, isNotAppliedFailure } from './battery-hold-service';
import { checkIoDeadline, withIoDeadline } from '@/lib/io-deadline';
import { logEvent } from '@/lib/observability';
import { siteMembershipEnabled } from '@/lib/site-membership-flag';
import type { TeslaClient } from '@/lib/tesla-client';
import { createTeslaClientForSiteMember } from '@/lib/tesla-client-factory';

// Keep a healthy connection independent of fallback discovery, including during rollback.
async function* reserveReaders(check: ReserveCheck, repo: BatteryHoldRepo) {
  yield () => createSiteTeslaClient(check.site_id);
  if (siteMembershipEnabled() || check.status === 'restored') {
    const holdId = Number(check.id);
    if (Number.isInteger(holdId) && holdId > 0) {
      const candidates = await repo.getRestoreCandidates(holdId);
      for (const memberId of candidates) {
        yield () => createTeslaClientForSiteMember(check.site_id, memberId);
      }
    }
  }
}

async function readReserve(check: ReserveCheck, repo: BatteryHoldRepo): Promise<ReserveResult> {
  for await (const make of reserveReaders(check, repo)) {
    checkIoDeadline();
    let client: TeslaClient | null;
    try {
      client = await make();
    } catch (error) {
      if (isNotAppliedFailure(error)) continue;
      throw error;
    }
    if (!client) continue;
    checkIoDeadline();
    try {
      const { backup_reserve_percent: reserve } = await client.getEnergySiteInfo(check.site_id);
      if (!Number.isInteger(reserve) || reserve < 0 || reserve > 100) return 'invalid';
      return reserve === check.expected ? 'confirmed' : 'mismatch';
    } catch (error) {
      if (isNotAppliedFailure(error)) continue;
      throw error;
    }
  }
  return 'unavailable';
}

// A mismatch could be a stale read or an intentional change. Never issue a write.
export async function verifyBatteryReserves(repo = new BatteryHoldRepo()): Promise<void> {
  const checks = await repo.claimReserveChecks();
  checkIoDeadline();
  const outcomes = await Promise.allSettled(checks.map(async check => {
    let result: ReserveResult;
    try {
      result = await withIoDeadline(4000, () => readReserve(check, repo));
    } catch {
      result = 'unavailable';
    }
    checkIoDeadline();
    if (!await repo.finishReserveCheck(check, result)) return;
    const fields = { operation: check.status === 'active' ? 'start' : 'restore', attempt: check.attempt, result };
    if (result === 'confirmed') logEvent('info', 'battery-hold.reserve-confirmed', fields);
    else if (check.attempt >= 3) logEvent('warn', 'battery-hold.reserve-unconfirmed', fields);
    else logEvent('info', 'battery-hold.reserve-retry', fields);
  }));
  if (outcomes.some(outcome => outcome.status === 'rejected')) throw new Error('Reserve check could not be saved');
}
