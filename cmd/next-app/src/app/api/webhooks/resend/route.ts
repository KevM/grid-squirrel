import { NextResponse } from 'next/server';
import { Resend } from 'resend';
import { logDeliveryEvent } from '@/lib/email/delivery-events';
import { logEvent, observeRoute } from '@/lib/observability';

export const dynamic = 'force-dynamic';

/** `new Resend()` throws without a key, but `webhooks.verify` only needs the webhook secret. */
const VERIFY_ONLY_API_KEY = 're_verify_only';

export const POST = observeRoute('/api/webhooks/resend', async (request: Request) => {
    // Cheap rejections first so unauthenticated probes never cost a body read.
    const webhookSecret = process.env.RESEND_WEBHOOK_SECRET?.trim();
    if (!webhookSecret) {
        // 503 so Resend retries once the secret is set.
        logEvent('error', 'email.webhook.unconfigured');
        return NextResponse.json({ error: 'Webhook not configured' }, { status: 503 });
    }

    const id = request.headers.get('svix-id');
    const timestamp = request.headers.get('svix-timestamp');
    const signature = request.headers.get('svix-signature');
    if (!id || !timestamp || !signature) {
        logEvent('warn', 'email.webhook.rejected', { reason: 'headers' });
        return NextResponse.json({ error: 'Missing signature headers' }, { status: 400 });
    }

    // Raw body only: parsing JSON before verifying breaks the signature.
    const payload = await request.text();

    let event;
    try {
        const resend = new Resend(process.env.RESEND_API_KEY?.trim() || VERIFY_ONLY_API_KEY);
        event = resend.webhooks.verify({ payload, headers: { id, timestamp, signature }, webhookSecret });
    } catch {
        logEvent('warn', 'email.webhook.rejected', { reason: 'signature' });
        return NextResponse.json({ error: 'Invalid signature' }, { status: 400 });
    }

    // The SDK's event union has typed data shapes; logDeliveryEvent reads them defensively.
    logDeliveryEvent(event as unknown as Parameters<typeof logDeliveryEvent>[0]);
    return NextResponse.json({ ok: true });
});
