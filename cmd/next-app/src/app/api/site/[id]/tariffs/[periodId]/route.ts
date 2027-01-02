import { writePeriod } from '../period-write';
import type { NextRequest } from 'next/server';

export const dynamic = 'force-dynamic';
// The background estimate can run for up to 40 seconds after the response.
export const maxDuration = 60;

export function PATCH(req: NextRequest, context: { params: Promise<{ id: string; periodId: string }> }) {
  return writePeriod(req, 'actual', { action: 'update', params: context.params });
}

export function DELETE(req: NextRequest, context: { params: Promise<{ id: string; periodId: string }> }) {
  return writePeriod(req, 'actual', { action: 'delete', params: context.params });
}
