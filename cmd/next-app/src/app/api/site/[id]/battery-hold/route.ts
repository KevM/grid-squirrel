export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser, verifySiteAccess } from '@/lib/auth-checks';
import { BatteryHoldRepo } from '@/features/battery-saver/server/battery-hold-repo';
import { createSiteTeslaClient, parkBattery, restoreBattery } from '@/features/battery-saver/server/battery-hold-service';
import { createMemberCommandClient } from '@/lib/tesla-client-factory';
import { siteMembershipEnabled } from '@/lib/site-membership-flag';
import { observeRoute } from '@/lib/observability';
import { isCrossOriginRequest } from '@/lib/request-security';

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!(await verifySiteAccess(id, 'read'))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
  }
  const repo = new BatteryHoldRepo();
  const [hold, notice] = await Promise.all([repo.getActiveHold(id), repo.getLatestCancelledUnacked(id)]);
  return NextResponse.json({ hold, notice });
}

export function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  return observeRoute('/api/site/[id]/battery-hold', () => handlePost(req, context))(req);
}

async function handlePost(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (isCrossOriginRequest(req)) {
    return NextResponse.json({ error: 'Cross-origin requests are not allowed' }, { status: 403 });
  }
  const contentType = req.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
  if (contentType !== 'application/json') {
    return NextResponse.json({ error: 'Content-Type must be application/json' }, { status: 415 });
  }

  const { id } = await params;
  if (!(await verifySiteAccess(id))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
  }

  const body = await req.json().catch(() => ({})) as {
    action?: string; expectedHoldId?: unknown; mode?: string; durationHours?: unknown; reserveChoice?: unknown;
  };
  const action = body?.action;
  const repo = new BatteryHoldRepo();

  if (action === 'dismiss') {
    const notice = await repo.getLatestCancelledUnacked(id);
    if (notice) await repo.acknowledge(notice.id);
    return NextResponse.json({ status: 'ok' });
  }

  if (action !== 'park' && action !== 'restore') {
    return NextResponse.json({ error: 'Invalid action' }, { status: 400 });
  }

  let mode: 'auto' | 'timer' = 'auto';
  let durationHours: number | undefined;
  let reserveChoice: 80 | 100 | undefined;
  if (action === 'park') {
    mode = body?.mode === 'timer' ? 'timer' : 'auto';
    if (mode === 'timer') {
      const h = Number(body?.durationHours);
      if (!Number.isInteger(h) || h < 1 || h > 24) {
        return NextResponse.json({ error: 'invalid_duration' }, { status: 400 });
      }
      durationHours = h;
    }
    if (body?.reserveChoice === 80 || body?.reserveChoice === 100) {
      reserveChoice = body.reserveChoice;
    }
  }

  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
  }
  // Only restoration can use the existing hold's recovery path.
  let result;
  if (action === 'park') {
    const client = await createMemberCommandClient(id, user.id);
    if (!client) return NextResponse.json({ error: 'needs_reauth' }, { status: 409 });
    result = await parkBattery({ client, repo, siteId: id, userId: user.id, mode, durationHours, reserveChoice });
  } else {
    const expectedHoldId = body.expectedHoldId;
    if (expectedHoldId !== undefined && (typeof expectedHoldId !== 'number'
      || !Number.isSafeInteger(expectedHoldId) || expectedHoldId < 1)) {
      return NextResponse.json({ error: 'invalid_hold_id' }, { status: 400 });
    }
    result = await restoreBattery({ expectedHoldId, client: await createSiteTeslaClient(id), repo, siteId: id, reason: 'manual',
      actorUserId: siteMembershipEnabled() ? user.id : undefined });
  }

  switch (result.status) {
    case 'ok':
    case 'already_active':
      return NextResponse.json({ status: result.status, hold: 'hold' in result ? result.hold : null });
    case 'reserve_changed':
      return NextResponse.json({ status: 'reserve_changed', current: result.current });
    case 'starts_paused':
      return NextResponse.json({ error: 'battery_saver_starts_paused' }, { status: 503 });
    case 'reserve_sync_pending':
      return NextResponse.json({ error: 'reserve_sync_pending' }, { status: 409 });
    case 'needs_choice':
      return NextResponse.json({ error: 'needs_choice', options: result.options }, { status: 422 });
    case 'no_active_hold':
      return NextResponse.json({ error: 'no_active_hold' }, { status: 409 });
    case 'no_soc':
      return NextResponse.json({ error: 'no_soc' }, { status: 422 });
    case 'needs_reauth':
      return NextResponse.json({ error: 'needs_reauth' }, { status: 409 });
    case 'commands_denied':
      return NextResponse.json({ error: 'commands_denied' }, { status: 403 });
    default:
      return NextResponse.json({ error: result.message }, { status: 500 });
  }
}
