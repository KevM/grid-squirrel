import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ verify: vi.fn(), logEvent: vi.fn(), logDeliveryEvent: vi.fn() }));

vi.mock('resend', () => ({
    Resend: class {
        webhooks = { verify: mocks.verify };
    },
}));
vi.mock('@/lib/observability', () => ({
    logEvent: mocks.logEvent,
    observeRoute: (_route: string, handler: unknown) => handler,
}));
vi.mock('@/lib/email/delivery-events', () => ({ logDeliveryEvent: mocks.logDeliveryEvent }));

import { POST } from './route';

const BODY = '{"type":"email.delivered","data":{"email_id":"em_1"}}';
const SVIX = { 'svix-id': 'msg_1', 'svix-timestamp': '1700000000', 'svix-signature': 'v1,abc' };

function post(headers: Record<string, string> = SVIX, body = BODY) {
    return POST(new Request('http://localhost/api/webhooks/resend', { method: 'POST', headers, body }));
}

describe('POST /api/webhooks/resend', () => {
    beforeEach(() => {
        vi.stubEnv('RESEND_WEBHOOK_SECRET', 'whsec_test');
        mocks.verify.mockReset();
        mocks.logEvent.mockReset();
        mocks.logDeliveryEvent.mockReset();
    });

    it('verifies the raw body with the svix headers and logs the event', async () => {
        const event = { type: 'email.delivered', data: { email_id: 'em_1' } };
        mocks.verify.mockReturnValue(event);
        const res = await post();
        expect(res.status).toBe(200);
        expect(mocks.verify).toHaveBeenCalledWith({
            payload: BODY,
            headers: { id: 'msg_1', timestamp: '1700000000', signature: 'v1,abc' },
            webhookSecret: 'whsec_test',
        });
        expect(mocks.logDeliveryEvent).toHaveBeenCalledWith(event);
    });

    it('missing svix headers is 400, logs a rejection and never calls verify', async () => {
        const res = await post({});
        expect(res.status).toBe(400);
        expect(mocks.logEvent).toHaveBeenCalledWith('warn', 'email.webhook.rejected', { reason: 'headers' });
        expect(mocks.verify).not.toHaveBeenCalled();
    });

    it('a bad signature is 400 and logs a rejection', async () => {
        mocks.verify.mockImplementation(() => {
            throw new Error('bad sig');
        });
        const res = await post();
        expect(res.status).toBe(400);
        expect(mocks.logEvent).toHaveBeenCalledWith('warn', 'email.webhook.rejected', { reason: 'signature' });
        expect(mocks.logDeliveryEvent).not.toHaveBeenCalled();
    });

    it('missing RESEND_WEBHOOK_SECRET is 503 and logs an error', async () => {
        vi.stubEnv('RESEND_WEBHOOK_SECRET', '');
        const res = await post();
        expect(res.status).toBe(503);
        expect(mocks.logEvent).toHaveBeenCalledWith('error', 'email.webhook.unconfigured');
        expect(mocks.verify).not.toHaveBeenCalled();
    });

    it('an ignored event type is still 200', async () => {
        mocks.verify.mockReturnValue({ type: 'email.opened', data: {} });
        mocks.logDeliveryEvent.mockReturnValue(false);
        const res = await post();
        expect(res.status).toBe(200);
    });
});
