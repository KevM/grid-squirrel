import { writePeriod } from '../../period-write';
import type { NextRequest } from 'next/server';

export const dynamic = 'force-dynamic';

export function PATCH(req: NextRequest, context: { params: Promise<{ id: string; periodId: string }> }) {
  return writePeriod(req, 'reference', { action: 'update', params: context.params });
}

export function DELETE(req: NextRequest, context: { params: Promise<{ id: string; periodId: string }> }) {
  return writePeriod(req, 'reference', { action: 'delete', params: context.params });
}
