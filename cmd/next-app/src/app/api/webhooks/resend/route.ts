import { NextResponse } from 'next/server';
import { Resend } from 'resend';
import { logDeliveryEvent } from '@/lib/email/delivery-events';
import { readBoundedRequestText } from '@/lib/oauth/bounded-body';
import { logEvent, observeRoute } from '@/lib/observability';

export const dynamic = 'force-dynamic';

/** `new Resend()` throws without a key, but `webhooks.verify` only needs the webhook secret. */
const VERIFY_ONLY_API_KEY = 're_verify_only';

// One client per instance: it builds ~15 sub-clients, and verify takes the secret per call.
let verifier: Resend | undefined;
function getVerifier(): Resend {
    verifier ??= new Resend(VERIFY_ONLY_API_KEY);
    return verifier;
}

/** Resend delivery events are a few KB; anything far bigger is not one. */
export const MAX_WEBHOOK_BYTES = 64 * 1024;

/** Svix's own replay window. */
const TIMESTAMP_TOLERANCE_SECONDS = 5 * 60;

function isFreshTimestamp(value: string, now: number): boolean {
    if (!/^\d{1,12}$/.test(value)) return false;
    return Math.abs(now / 1000 - Number(value)) <= TIMESTAMP_TOLERANCE_SECONDS;
}

function tooLarge() {
    logEvent('warn', 'email.webhook.rejected', { reason: 'size' });
    return NextResponse.json({ error: 'Payload too large' }, { status: 413 });
}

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

    if (!isFreshTimestamp(timestamp, Date.now())) {
        logEvent('warn', 'email.webhook.rejected', { reason: 'timestamp' });
        return NextResponse.json({ error: 'Invalid timestamp' }, { status: 400 });
    }

    // Raw body only: parsing JSON before verifying breaks the signature.
    const payload = await readBoundedRequestText(request, MAX_WEBHOOK_BYTES);
    if (payload === null) return tooLarge();

    let event;
    try {
        event = getVerifier().webhooks.verify({ payload, headers: { id, timestamp, signature }, webhookSecret });
    } catch {
        logEvent('warn', 'email.webhook.rejected', { reason: 'signature' });
        return NextResponse.json({ error: 'Invalid signature' }, { status: 400 });
    }

    // The SDK's event union has typed data shapes; logDeliveryEvent reads them defensively.
    logDeliveryEvent(event as unknown as Parameters<typeof logDeliveryEvent>[0]);
    return NextResponse.json({ ok: true });
});
