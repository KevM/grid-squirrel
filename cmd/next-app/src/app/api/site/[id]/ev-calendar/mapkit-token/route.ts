import { json } from '../calendar-http';
import { NextRequest } from 'next/server';
import { verifySiteAccess } from '@/lib/auth-checks';
import { observeRoute, setLogContext } from '@/lib/observability';
import { appleMapsCredentialsFromEnv, appleMapsJsToken } from '@/features/ev-calendar/server/apple-maps-client';

export const dynamic = 'force-dynamic';

export function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
    return observeRoute('/api/site/[id]/ev-calendar/mapkit-token', async () => {
        const { id: siteId } = await context.params;
        setLogContext({ siteId });
        if (!(await verifySiteAccess(siteId))) return json({ error: 'Unauthorized' }, 401);

        const credentials = appleMapsCredentialsFromEnv();
        if (!credentials) return json({ token: null }, 200);

        const origin = req.nextUrl.origin;
        const token = appleMapsJsToken(credentials, origin);
        return json({ token }, 200);
    })(req);
}
