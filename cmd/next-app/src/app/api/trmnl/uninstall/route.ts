import { errorFields, logEvent } from '@/lib/observability';
import { NextResponse } from 'next/server';
import { TrmnlService } from '@/features/trmnl/server/trmnl-service';

export async function POST(request: Request) {
    try {
        const body = await request.json();
        const user_uuid = body?.user_uuid;

        if (typeof user_uuid !== 'string' || !user_uuid.trim()) {
            return NextResponse.json({ error: 'Missing user_uuid' }, { status: 400 });
        }

        const token = /^Bearer (\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1];
        if (!token) {
            logEvent('warn', 'trmnl.uninstall.unauthorized');
            return NextResponse.json({ error: 'Unauthorized: Missing Bearer token' }, { status: 401 });
        }

        // Acknowledge retries without revealing whether this UUID is still linked.
        const deleted = await new TrmnlService().deleteInstallation(user_uuid, token);
        if (!deleted) logEvent('info', 'trmnl.uninstall.not-matched');
        return NextResponse.json({ success: true });
    } catch (error) {
        logEvent('error', 'trmnl.uninstall.failed', errorFields(error));
        return NextResponse.json({ error: 'Could not uninstall the display.' }, { status: 500 });
    }
}
