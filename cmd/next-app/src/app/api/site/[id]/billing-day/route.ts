import { isJsonContentType } from '@/lib/json-content-type';
import { NextRequest, NextResponse } from 'next/server';
import { verifySiteAccess } from '@/lib/auth-checks';
import { parseBillingDay } from '@/features/billing/domain/billing-cycle';
import { SiteRepo } from '@/lib/site-repo';
import { withRequestContext } from '@/lib/request-context';
import { isCrossOriginRequest } from '@/lib/request-security';

export const dynamic = 'force-dynamic';

const PRIVATE_RESPONSE = { 'Cache-Control': 'private, no-store' };

function jsonError(error: string, status: number): NextResponse {
    return NextResponse.json({ error }, { status, headers: PRIVATE_RESPONSE });
}

/**
 * Sets a site's billing day and marks it confirmed. Posting the day a site
 * already has is valid: it is how a person confirms the default. The write is
 * authenticated by the site_auth cookie, so browser cross-origin requests are
 * refused; native requests send no Origin header and pass.
 */
export async function POST(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
    return withRequestContext(async () => {
        if (!isJsonContentType(request)) return jsonError('Content-Type must be application/json', 415);

        if (isCrossOriginRequest(request)) {
            return jsonError('Cross-origin requests are not allowed', 403);
        }

        const { id: siteId } = await params;
        if (!siteId) return jsonError('Missing siteId', 400);

        let body: { billingDay?: unknown };
        try {
            body = await request.json();
        } catch {
            return jsonError('Invalid JSON body', 400);
        }
        if (!body || typeof body !== 'object') return jsonError('Invalid JSON body', 400);

        // A day sent as a string would make a client bug look like success; native clients send numbers.
        const day = typeof body.billingDay === 'number' ? parseBillingDay(body.billingDay) : null;
        if (day === null) return jsonError('Invalid billingDay', 400);

        if (!(await verifySiteAccess(siteId))) return jsonError('Unauthorized', 401);

        await new SiteRepo().updateSiteBillingDay(siteId, day);
        return NextResponse.json({ billingDay: day, billingDayConfirmed: true }, { headers: PRIVATE_RESPONSE });
    });
}
