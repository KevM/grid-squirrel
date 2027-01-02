import { writePeriod } from '../period-write';
import type { NextRequest } from 'next/server';

export const dynamic = 'force-dynamic';

export function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  return writePeriod(req, 'reference', { action: 'save', params: context.params });
}
