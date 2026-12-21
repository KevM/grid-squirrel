import { errorFields, logEvent } from '@/lib/observability';
import { NextResponse } from 'next/server';
import { TrmnlService } from '@/lib/trmnl-service';
import { verifyTrmnlRequestAuth } from '@/lib/trmnl-auth';

export async function POST(request: Request) {
    try {
        const body = await request.json();
        const user_uuid = body?.user_uuid;

        if (typeof user_uuid !== 'string' || !user_uuid.trim()) {
            return NextResponse.json({ error: 'Missing user_uuid' }, { status: 400 });
        }

        const service = new TrmnlService();
        const installation = await service.getInstallationByUuid(user_uuid, { includeTokens: true });

        if (!installation) {
            // Idempotent success
            return NextResponse.json({ success: true });
        }

        // Verify Bearer Token
        const authHeader = request.headers.get('Authorization');
        if (!authHeader || !authHeader.startsWith('Bearer ')) {
            logEvent('warn', 'trmnl.uninstall.unauthorized');
            return NextResponse.json({ error: 'Unauthorized: Missing Bearer token' }, { status: 401 });
        }

        const token = authHeader.split(' ')[1];
        const isAuthorized = await verifyTrmnlRequestAuth(token, user_uuid, installation);

        if (!isAuthorized) {
            logEvent('warn', 'trmnl.uninstall.unauthorized');
            return NextResponse.json({ error: 'Unauthorized: Invalid token' }, { status: 401 });
        }

        // Proceed to delete
        await service.deleteInstallation(user_uuid);

        return NextResponse.json({ success: true });
    } catch (error) {
        logEvent('error', 'trmnl.uninstall.failed', errorFields(error));
        return NextResponse.json({ error: 'Could not uninstall the display.' }, { status: 500 });
    }
}
