import { getCurrentUser, verifySiteAccess } from '@/lib/auth-checks';
import { BatteryHoldRepo } from '@/features/battery-saver/server/battery-hold-repo';
import { isCrossOriginRequest } from '@/lib/request-security';
import { createMemberCommandClient } from '@/lib/tesla-client-factory';

export const dynamic = 'force-dynamic';

const headers = { 'Cache-Control': 'private, no-store' };

function unavailable(status = 503) {
  return Response.json({ error: 'reserve_unavailable' }, { status, headers });
}

// Separate from the automatically refreshed hold status. Never issue a command or
// use another member's connection to preview a change on behalf of this user.
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    if (isCrossOriginRequest(request)) return unavailable(403);
    const { id } = await params;
    const user = await getCurrentUser();
    if (!user || !(await verifySiteAccess(id))) return unavailable(403);

    // Same strict personal mapping as tariff sync, including suspension and reconnect checks.
    const client = await createMemberCommandClient(id, user.id, { rateLimit: 'surface' });
    if (!client) return unavailable();
    const repo = new BatteryHoldRepo();
    const hardware = await repo.getStartClaimKey(id);
    const checkedAt = new Date();
    const info = await client.getEnergySiteInfo(id);
    const reserve = info?.backup_reserve_percent;
    if (!Number.isInteger(reserve) || reserve < 0 || reserve > 100 ||
        (hardware !== `site:${id}` && info.id !== hardware)) return unavailable();

    // A just-restored Powerwall can still report its temporary target for a minute.
    const [active, restored] = await Promise.all([
      repo.getActiveHoldForClaim(hardware), repo.getLatestRestoredHoldForClaim(hardware),
    ]);
    if (active || (restored?.restored_at && checkedAt.getTime() - restored.restored_at.getTime() < 60_000 &&
        restored.target_reserve !== restored.original_reserve && reserve === restored.target_reserve)) {
      return unavailable();
    }
    return Response.json({ siteID: id, reserve, checkedAt: checkedAt.toISOString() }, { headers });
  } catch {
    return unavailable();
  }
}
