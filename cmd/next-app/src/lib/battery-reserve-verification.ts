import { BatteryHoldRepo, type ReserveCheck, type ReserveResult } from './battery-hold-repo';
import { createSiteTeslaClient } from './battery-hold-service';
import { checkIoDeadline, withIoDeadline } from './io-deadline';
import { logEvent } from './observability';

async function readReserve(check: ReserveCheck): Promise<ReserveResult> {
  const client = await createSiteTeslaClient(check.site_id);
  if (!client) return 'unavailable';
  checkIoDeadline();
  const { backup_reserve_percent: reserve } = await client.getEnergySiteInfo(check.site_id);
  if (!Number.isInteger(reserve) || reserve < 0 || reserve > 100) return 'invalid';
  return reserve === check.expected ? 'confirmed' : 'mismatch';
}

// A mismatch could be a stale read or an intentional change. Never issue a write.
export async function verifyBatteryReserves(repo = new BatteryHoldRepo()): Promise<void> {
  const checks = await repo.claimReserveChecks();
  checkIoDeadline();
  const outcomes = await Promise.allSettled(checks.map(async check => {
    let result: ReserveResult;
    try {
      result = await withIoDeadline(4000, () => readReserve(check));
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
