import { NextRequest, NextResponse } from 'next/server';
import { accountsSignInEnabled } from './accounts-flag';
import { isCrossOriginRequest } from '../request-security';

const NO_STORE = { 'Cache-Control': 'no-store', Pragma: 'no-cache' };

export function json(body: Record<string, unknown>, status = 200): NextResponse {
    return NextResponse.json(body, { status, headers: NO_STORE });
}

export function rejectEmailRequest(request: NextRequest) {
    if (!accountsSignInEnabled()) return new NextResponse(null, { status: 404 });
    if (isCrossOriginRequest(request)) return json({ error: 'forbidden' }, 403);
}
