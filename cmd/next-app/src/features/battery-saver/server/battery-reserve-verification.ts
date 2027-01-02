import * as holdStore from './battery-hold-repo';
import { type ReserveCheck, type ReserveResult } from './battery-hold-repo';
import { readReserveWithFailover, validReserve } from './reserve-access';
import { checkIoDeadline, withIoDeadline } from '@/lib/io-deadline';
import { logEvent } from '@/lib/observability';
import { siteMembershipEnabled } from '@/lib/site-membership-flag';
import { createTeslaClientForSite } from '@/lib/tesla-client-factory';

async function readReserve(check: ReserveCheck, repo: typeof holdStore): Promise<ReserveResult> {
  const reserve = await readReserveWithFailover(check.site_id, () => createTeslaClientForSite(check.site_id), async () => {
    if (!siteMembershipEnabled() && check.status !== 'restored') return [];
    const holdId = Number(check.id);
    return Number.isInteger(holdId) && holdId > 0 ? repo.getRestoreCandidates(holdId) : [];
  });
  if (!validReserve(reserve)) return 'invalid';
  return reserve === check.expected ? 'confirmed' : 'mismatch';
}

// A mismatch could be a stale read or an intentional change. Never issue a write.
export async function verifyBatteryReserves(repo = holdStore): Promise<void> {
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
